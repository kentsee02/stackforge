import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import metadata from '../../package.json' with { type: 'json' };
import { catalog } from '../generation/catalog.mjs';
import { generateProject } from '../generation/generator.mjs';
import { checkEnvironment } from '../generation/environment.mjs';
import { publishProject } from '../platform/git.mjs';
import { run } from '../platform/process.mjs';
import { Jobs } from '../generation/jobs.mjs';
import { defaultProjectsDirectory, projectPathKey, samePath } from '../platform/paths.mjs';
import { Settings } from '../platform/settings.mjs';
import { createDesktop } from '../platform/desktop.mjs';
import { operationJournal } from '../platform/operation-journal.mjs';
import { localEnvironmentInventory } from '../platform/environment-inventory.mjs';
import { createIntegrationChecks } from '../platform/integration-checks.mjs';
import { ProjectRuntime } from '../projects/project-runtime.mjs';
import { ProjectConfig } from '../projects/project-config.mjs';
import { ProjectOperations } from '../projects/project-operations.mjs';
import { cloneGithub } from '../projects/project-clone.mjs';
import { createProjectRegistry } from '../projects/project-registry.mjs';
import { createProjectRemoval } from '../projects/project-removal.mjs';
import { createProjectQueries } from '../projects/project-queries.mjs';
import { discoverDatabases } from '../database/discovery.mjs';
import { ProjectDatabase } from '../database/docker/project-database.mjs';
import { hasImportedCompose } from '../database/docker/imported-database.mjs';
import { createDatabaseWorkflows } from '../database/workflows.mjs';
import { serveAsset } from './assets.mjs';
import { createDatabaseRoutes } from './database-routes.mjs';
import { createProjectWorkflows } from '../projects/project-workflows.mjs';
import { prepareProjectCheck } from '../projects/project-tools.mjs';
import { createScheduledChecks } from '../projects/scheduled-checks.mjs';
import { createProjectRoutes } from './project-routes.mjs';
import { createGenerationRoutes } from './generation-routes.mjs';
import { createTaskRoutes } from './task-routes.mjs';
import { createAiRoutes } from './ai-routes.mjs';
import { createRequestHandler, get, post } from './router.mjs';
import { dashboardSnapshot } from './dashboard.mjs';
import { send } from './response.mjs';
import { archiveRequestTimeout, standardRequestTimeout } from './request-deadline.mjs';
import { aiAdvice } from '../ai/advice.mjs';
import { localOllama } from '../ai/local-model.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const identity = {
  application: 'stackforge-local',
  version: metadata.version,
  project: createHash('sha256')
    .update(process.platform === 'win32' ? root.toLowerCase() : root)
    .digest('hex')
};

function retryPublication(path, options, report, { signal, verifyProject }) {
  const command = (name, args, config = {}) => run(name, args, { ...config, signal });
  return publishProject(path, options, report, command, verifyProject);
}

export function createApp({
  generate = generateProject,
  check = checkEnvironment,
  inspectEnvironment = localEnvironmentInventory(),
  publish = retryPublication,
  clone = cloneGithub,
  defaultDir = defaultProjectsDirectory(),
  stateDir = resolve(root, '.stackforge/jobs'),
  settingsFile = stateDir ? join(dirname(stateDir), 'settings.json') : false,
  desktop = createDesktop(),
  integrations = createIntegrationChecks({ desktop }),
  runtime = new ProjectRuntime(),
  operations = new ProjectOperations(),
  projectDatabase = new ProjectDatabase(operations.command),
  localDatabase = {},
  databaseAdapters = {},
  scheduledCheckOptions = {},
  localModel = localOllama(),
  requestTimeouts = /** @type {{ standard?: number, archive?: number }} */ ({}),
  onError = /** @type {((error: unknown, context: { method: string | undefined, pathname: string }) => void) | undefined} */ (
    undefined
  )
} = {}) {
  const token = randomBytes(32).toString('hex');
  const settings = new Settings(settingsFile);
  const projectConfig = new ProjectConfig(stateDir ? join(dirname(stateDir), 'projects.json') : false);
  const activity = operationJournal(
    stateDir ? join(dirname(stateDir), 'project-operations.jsonl') : false,
    new Set(['install', 'check-build', 'check-test', 'check-lint', 'check-package']),
    'Could not save a StackForge project operation record.'
  );
  const jobs = new Jobs({
    directory: stateDir,
    generate,
    check,
    publish,
    relocatedPath: id => projectConfig.value.locations[id]
  });
  const removals = new Map();
  const configWrites = new Map();
  let closing = false;
  const managedProjects = () => projects.list();
  const ai = aiAdvice(localModel, managedProjects);
  const database = createDatabaseWorkflows({
    stateDir,
    projectDatabase,
    projectOperationActive: project => operations.active(project),
    databaseAdapters,
    projectConfig,
    managedProjects,
    runtime,
    removals,
    configWrites,
    localDatabase,
    isClosing: () => closing
  });
  const databaseRoutes = createDatabaseRoutes({ database, managedProjects, runtime });
  const isProjectBusy = project => {
    const key = projectPathKey(project.path);
    return (
      removals.has(key) ||
      configWrites.has(key) ||
      database.blocksProjectAction(project) ||
      Boolean(operations.active(project))
    );
  };
  const isProjectRunning = project => ['starting', 'running', 'stopping'].includes(runtime.status(project).status);
  const projects = createProjectRegistry({
    projectConfig,
    generatedProjects: () => jobs.projects(),
    isProjectBusy,
    isProjectRunning,
    discoverDatabases,
    syncDatabaseBindings: database.scan,
    cleanupReplacedClone: database.cleanupReplacedClone,
    guardDevelopmentRemoval: database.guardDevelopmentRemoval,
    configWrites
  });
  void projects.retryCloneCleanup();
  const removeProject = createProjectRemoval({
    projectConfig,
    removals,
    isProjectBusy,
    isProjectRunning,
    trashProject: (...args) => desktop.trashProject(...args),
    isCreatingProject: () => jobs.busy,
    isRegistered: project =>
      managedProjects().some(
        item => item.id === project.id && projectPathKey(item.path) === projectPathKey(project.path)
      ),
    removeDatabaseProfiles: database.removeProfiles,
    removeDatabaseRegistration: database.removeRegistration,
    recordProfileCleanup: project => database.record(project, 'database-profile-cleanup'),
    guardDevelopmentRemoval: database.guardDevelopmentRemoval
  });

  const execute = createProjectWorkflows({
    projectConfig,
    operations,
    runtime,
    removals,
    configWrites,
    removeProject,
    databaseBusy: database.blocksProjectAction,
    runDatabaseAction: database.runProjectAction,
    launcherEnvironment: database.launcherEnvironment,
    discoverDatabases,
    recordDatabase: database.record,
    recordActivity: activity.begin,
    syncDatabaseBindings: database.scan,
    openProject: (...args) => desktop.openProject(...args)
  });
  const scheduledChecks = createScheduledChecks({
    ...scheduledCheckOptions,
    directory: stateDir && join(dirname(stateDir), 'scheduled-checks'),
    projects: managedProjects,
    prepare: (project, id) =>
      prepareProjectCheck({ ...project, customChecks: projectConfig.checks(project) }, id, true),
    canDispatch: project => !closing && !isProjectRunning(project) && !isProjectBusy(project),
    dispatch: async (project, task, record) => {
      const current = managedProjects().find(item => item.id === project.id && samePath(item.path, project.path));
      if (!current) throw new Error('The scheduled project is no longer registered.');
      return execute(
        current,
        'run-check',
        { check: task.checkId },
        { id: task.id, approval: task.approval, record }
      );
    }
  });
  const queries = createProjectQueries({
    projects,
    projectConfig,
    operations,
    runtime,
    removals,
    databaseOperation: database.operation,
    activity: activity.recent,
    databaseActivity: database.activity,
    hasImportedCompose,
    discoverDatabases,
    inspectEnvironment,
    version: identity.version,
    scheduledActivity: async project => ({ entries: (await scheduledChecks.snapshot(project.id)).history })
  });
  const projectRoutes = createProjectRoutes({
    projects,
    queries,
    databaseRoutes,
    ai,
    clone,
    execute,
    redact: database.redact
  });
  const generationRoutes = createGenerationRoutes({ jobs, check, desktop });
  const taskRoutes = createTaskRoutes({
    projects: managedProjects,
    jobs,
    operations,
    database,
    activity,
    scheduledChecks
  });

  const routes = [
    get('/api/identity', ({ res }) => send(res, 200, identity), { early: true }),
    get('/api/state', async ({ res }) =>
      send(res, 200, {
        catalog,
        token,
        defaultDir,
        node: process.version,
        platform: process.platform,
        version: identity.version,
        jobs: jobs.list(),
        preferences: settings.value,
        desktop: await desktop.capabilities()
      })
    ),
    get('/api/tasks', ({ res }) => taskRoutes.list(res)),
    get('/api/environment', async ({ res }) => send(res, 200, await inspectEnvironment())),
    get('/api/integrations', async ({ res }) => send(res, 200, await integrations.inspect())),
    get('/api/dashboard', async ({ res }) =>
      send(
        res,
        200,
        await dashboardSnapshot({
          projects: queries.overview,
          databases: database.overview,
          tasks: taskRoutes.snapshot
        })
      )
    ),
    post('/api/tasks/cancel', ({ res, payload }) => taskRoutes.cancel(res, payload)),
    post('/api/tasks/schedule', ({ res, payload }) => taskRoutes.schedule(res, payload)),
    post('/api/integrations/github', async ({ res }) => send(res, 200, await integrations.verifyGithub())),
    post('/api/preferences', async ({ res, payload }) => {
      try {
        return send(res, 200, await settings.save(payload));
      } catch (error) {
        return send(res, 400, { error: error.message });
      }
    }),
    post(
      '/api/desktop/pick-directory',
      async ({ res, payload }) => {
        const controller = new AbortController();
        res.once('close', () => {
          if (!res.writableEnded) controller.abort();
        });
        try {
          const path = await desktop.pickDirectory(
            typeof payload.initialDir === 'string' && payload.initialDir ? payload.initialDir : defaultDir,
            {
              language: typeof payload.language === 'string' ? payload.language : undefined,
              signal: controller.signal
            }
          );
          return send(res, 200, { path });
        } catch (error) {
          return send(res, 400, { error: error.message });
        }
      },
      { before: ['creation'] }
    ),
    ...createAiRoutes({ ai, localModel, settings }),
    ...projectRoutes.routes,
    ...databaseRoutes.archive,
    ...generationRoutes
  ];
  const guards = {
    creation: () => (jobs.busy ? 'A task is running. Wait or cancel it.' : undefined),
    clone: () => (projectRoutes.cloning ? 'Wait for the GitHub clone to finish.' : undefined),
    removals: () => {
      if (removals.size)
        return [...removals.values()].some(removal => removal.moving)
          ? 'Wait for the project to finish moving to the trash.'
          : 'Wait for StackForge to finish its current task.';
    },
    workspace: () => (jobs.busy || removals.size ? 'Wait for StackForge to finish its current task.' : undefined)
  };
  const ordinaryTimeout = requestTimeouts.standard ?? standardRequestTimeout;
  const archiveTimeout = requestTimeouts.archive ?? archiveRequestTimeout;
  const logError =
    onError ??
    ((error, { method, pathname }) => {
      const detail = error instanceof Error ? error.stack || error.message : String(error);
      console.error(`[StackForge] Unhandled ${method ?? 'UNKNOWN'} ${pathname}: ${database.redact(detail)}`);
    });
  const handle = createRequestHandler({
    routes,
    token,
    ordinaryTimeout,
    archiveTimeout,
    guards,
    serveAsset,
    ready: () => Promise.all([jobs.ready, settings.ready, projectConfig.ready]),
    closing: () => closing,
    onError: logError
  });
  const server = createServer({ headersTimeout: ordinaryTimeout, requestTimeout: archiveTimeout }, handle);
  server.once('listening', () => {
    void Promise.all([jobs.ready, projectConfig.ready])
      .then(() => scheduledChecks.start())
      .catch(() => {});
  });
  let shuttingDown;
  function shutdownTasks() {
    if (shuttingDown) return shuttingDown;
    closing = true;
    shuttingDown = (async () => {
      await scheduledChecks.shutdown();
      desktop.shutdown();
      const clone = projectRoutes.shutdown();
      await Promise.allSettled([
        jobs.shutdown(),
        settings.pending,
        projectConfig.pending,
        runtime.shutdown(),
        operations.shutdown(),
        clone,
        projects.pendingCleanup,
        ...Array.from(removals.values(), removal => removal.done),
        ...configWrites.values(),
        database.shutdown()
      ]);
      await activity.pending;
    })();
    return shuttingDown;
  }
  return Object.assign(server, { jobs, shutdownTasks });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 4310);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('PORT must be an integer between 1 and 65535.');
  const server = createApp();
  server.on('error', error => {
    console.error(
      'code' in error && error.code === 'EADDRINUSE'
        ? `Port ${port} is occupied. Set PORT and try again.`
        : error.message
    );
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () =>
    console.log(`\n  StackForge ${identity.version}\n  Open http://127.0.0.1:${port}\n  Ctrl+C to stop\n`)
  );
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await server.shutdownTasks();
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
  };
  for (const event of ['SIGINT', 'SIGTERM']) process.on(event, shutdown);
}
