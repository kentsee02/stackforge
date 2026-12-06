import { join } from 'node:path';
import { createProjectClone } from '../projects/project-clone.mjs';
import { inspectRecordedProject } from '../workspace/project-folder.mjs';
import { ProjectActionError } from '../projects/project-workflows.mjs';
import { addProjectLogSecrets, databaseRedactor } from '../platform/log-redaction.mjs';
import { samePath } from '../platform/paths.mjs';
import { get, post, projectPath } from './router.mjs';
import { send } from './response.mjs';

const projectViews = [
  'activity',
  'checks',
  'git',
  'dependencies',
  'startup-suggestions',
  'startup-preflight',
  'clone-prepare'
];
const changes = ['ports', 'check-config', 'startup', 'trash', 'remove', 'install-terminal'];
const operations = [
  'start',
  'stop',
  'prepare',
  'install',
  'install-cancel',
  'database-start',
  'database-stop',
  'database-delete',
  'run-check',
  'check-cancel'
];

export function createProjectRoutes({ projects, queries, databaseRoutes, clone, execute, ai, redact }) {
  const clones = createProjectClone({
    clone,
    beforePromotion: projects.guardCloneReplacement,
    register: async (path, cloneInfo) => queries.describe(await projects.register(path, cloneInfo))
  });

  const registered = project =>
    projects.list().some(item => item.id === project.id && samePath(item.path, project.path));
  const registrationChanged = res =>
    send(res, 409, { error: 'The project registration has changed. Refresh Projects and try again.' });

  function forProject(run) {
    return context => {
      const project = projects.list().find(item => item.id === context.params[0]);
      if (!project) return send(context.res, 404, { error: 'This project was not found in StackForge.' });
      return run(project, context);
    };
  }

  function inspect(view) {
    return forProject(async (project, { res, url }) => {
      try {
        const result = await queries.inspect(project, view);
        if (view === 'startup-suggestions' && url.searchParams.get('ai') === '1')
          result.aiReview = ai.startupReview(project, result);
        return send(res, 200, result);
      } catch (error) {
        const projectRedactor = databaseRedactor();
        try {
          const { directory } = await inspectRecordedProject(project);
          const folders = ['', 'frontend', 'backend'].map(folder => join(directory, folder));
          await Promise.all(folders.map(folder => addProjectLogSecrets(projectRedactor, folder)));
        } catch {
          /* General redaction still applies when the recorded folder cannot be read. */
        }
        const message = redact(projectRedactor.text(error.message)).split('\n')[0].trim();
        return send(res, 409, { error: message });
      }
    });
  }

  function mutate(action, status) {
    return post(
      projectPath(action),
      forProject(async (project, { res, payload }) => {
        if (!registered(project)) return registrationChanged(res);
        try {
          return send(res, status, await execute(project, action, payload));
        } catch (error) {
          if (!(error instanceof ProjectActionError)) throw error;
          return send(res, error.invalid ? 400 : 409, { error: error.message, diagnostic: error.diagnostic });
        }
      })
    );
  }

  const routes = [
    get('/api/projects', async ({ res, url }) =>
      send(res, 200, { projects: await queries.list(url.searchParams.get('logs')) })
    ),
    ...projectViews.map(view => get(projectPath(view), inspect(view))),
    ...databaseRoutes.views.map(view =>
      get(
        projectPath(view),
        forProject((project, { res, url }) => databaseRoutes.view(res, project, view, url.searchParams))
      )
    ),
    ...databaseRoutes.actions.map(action =>
      post(
        projectPath(action),
        forProject((project, { res, payload }) => databaseRoutes.action(res, project, action, payload))
      )
    ),
    ...changes.map(action => mutate(action, 200)),
    ...operations.map(action => mutate(action, 202)),
    post(
      projectPath('diagnostic-report'),
      forProject(async (project, { res, payload }) => {
        if (!['install', 'startup'].includes(payload.source))
          return send(res, 400, { error: 'Choose an operation for the diagnostic report.' });
        const report = await queries.supportReport(project, payload.source);
        if (!registered(project)) return registrationChanged(res);
        return send(res, 200, { report, aiReview: ai.diagnosticReview(project, payload.source, report) });
      })
    ),
    post('/api/projects/clone-cancel', ({ res, payload }) => {
      try {
        clones.cancel(payload.requestId);
      } catch (error) {
        return send(res, 409, { error: error.message });
      }
      return send(res, 202, { cancelling: true });
    }),
    post(
      '/api/projects/clone',
      async ({ res, payload }) => {
        const { requestId } = payload;
        if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId))) {
          return send(res, 400, { error: 'Invalid JSON request.' });
        }
        const task = clones.start(payload);
        res.once('close', () => {
          if (!res.writableFinished) task.cancelIfPending();
        });
        try {
          const project = await task.done;
          if (!res.destroyed) return send(res, 201, project);
        } catch (error) {
          if (!res.destroyed)
            return send(res, 409, { error: error.name === 'AbortError' ? 'Cloning cancelled.' : error.message });
        }
      },
      { after: ['clone', 'workspace'] }
    ),
    post(
      '/api/projects/import',
      async ({ res, payload }) => {
        try {
          return send(res, 201, await queries.describe(await projects.register(payload.path)));
        } catch (error) {
          return send(res, 400, { error: error.message });
        }
      },
      { after: ['clone', 'removals', 'workspace'] }
    )
  ];

  return {
    routes,
    get cloning() {
      return clones.active;
    },
    shutdown: clones.shutdown
  };
}
