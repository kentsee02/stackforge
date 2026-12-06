import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { databaseRedactor } from './security/secrets.mjs';
import { databaseOperationLog } from './security/operation-log.mjs';
import { databaseResources } from './resources.mjs';
import { databaseVault } from './security/vault.mjs';
import { DatabaseRegistry } from './registry.mjs';
import { developmentProviders } from './development.mjs';
import { cloudDatabaseLifecycle } from './cloud/lifecycle.mjs';
import { createDatabaseBindings } from './workflows/bindings.mjs';
import { createDatabaseOperations } from './workflows/operations.mjs';
import { createArchiveWorkflows } from './workflows/archives.mjs';
import { databaseDiscovery } from './workflows/discovery.mjs';
import { createComposeWorkflows } from './workflows/compose.mjs';
import { createInitializationWorkflow } from './workflows/initialization.mjs';
import { createMigrationWorkflows } from './workflows/migrations.mjs';
import { createResourceWorkflow } from './workflows/resources.mjs';

export function createDatabaseWorkflows({
  stateDir,
  projectDatabase,
  projectOperationActive,
  databaseAdapters,
  projectConfig,
  managedProjects,
  runtime,
  removals,
  configWrites,
  localDatabase,
  isClosing
}) {
  const redactDatabase = databaseRedactor(process.env);
  const databaseLog = databaseOperationLog(
    stateDir ? join(dirname(stateDir), 'database-operations.jsonl') : false
  );
  const databaseRegistry = new DatabaseRegistry(stateDir ? join(dirname(stateDir), 'databases.json') : undefined);
  const stagingRoot = stateDir ? join(dirname(stateDir), 'stackforge-backup-work') : tmpdir();
  const vault =
    databaseAdapters.vault ?? databaseVault(stateDir ? join(dirname(stateDir), 'credentials') : undefined);
  const operations = createDatabaseOperations({ removals, configWrites, projectOperationActive, isClosing });
  const bindings = createDatabaseBindings({
    databaseRegistry,
    projectConfig,
    managedProjects,
    findDedicated: (project, id) => development.archiveBinding(project, id)
  });
  const { verifyShared } = bindings;
  const cloud = cloudDatabaseLifecycle({
    registry: databaseRegistry,
    vault,
    available: Boolean(stateDir),
    fetchImpl: databaseAdapters.neonFetch,
    verifyShared
  });
  const development = developmentProviders({
    registry: databaseRegistry,
    vault,
    dockerOptions: databaseAdapters.developmentPostgres,
    nativeOptions: databaseAdapters.nativeDevelopment,
    directory: stateDir ? join(dirname(stateDir), 'native-databases') : undefined,
    verifyShared
  });
  const resources = databaseResources({
    registry: databaseRegistry,
    projectDatabase,
    directory: stagingRoot,
    vault,
    ...databaseAdapters,
    resolveLocalClient: development.client,
    resolveDedicated: development.archiveTarget
  });

  const discovery = databaseDiscovery({ bindings, databaseRegistry, development });
  const compose = createComposeWorkflows({
    projectDatabase,
    projectConfig,
    runtime,
    bindings,
    redact: redactDatabase.text
  });
  const archives = createArchiveWorkflows({
    projectDatabase,
    projectConfig,
    databaseLog,
    resources,
    bindings,
    trackTransfer: operations.trackTransfer
  });
  const { trackWrite, initializationBlocked, resourceBlocked } = operations;
  const migrations = createMigrationWorkflows({
    development,
    runtime,
    localDatabase,
    databaseAdapters,
    stagingRoot,
    databaseRegistry,
    databaseLog,
    bindings,
    managedProjects,
    trackWrite
  });
  const resourceAction = createResourceWorkflow({
    runtime,
    cloud,
    development,
    databaseLog,
    databaseRegistry,
    stagingRoot,
    databaseAdapters,
    localDatabase,
    resources,
    bindings,
    migrations,
    trackWrite,
    resourceBlocked
  });
  const localAction = createInitializationWorkflow({
    bindings,
    runtime,
    databaseRegistry,
    databaseLog,
    development,
    localDatabase,
    trackWrite,
    initializationBlocked
  });

  function inspect(project, view, options) {
    if (view === 'database-development') return development.inspect(project);
    if (view === 'database-cloud') return cloud.inspect(project);
    if (view === 'database-discovery') return discovery(project);
    if (view === 'database-delete') return compose.previewDeletion(project);
    return compose.inspect(project, options);
  }

  async function cleanupReplacedClone(id) {
    const project = { id };
    const record = databaseLog.begin(project, 'database-profile-cleanup');
    try {
      await removeDatabaseProfiles(project);
      await databaseRegistry.remove(id);
      await record('succeeded');
    } catch (error) {
      await record('failed');
      throw error;
    }
  }

  async function removeDatabaseProfiles(project) {
    await resources.removeProfiles(project);
    await cloud.removeProfile(project);
  }

  return {
    inspect,
    resourceAction,
    localAction,
    ...archives,
    stagingRoot,
    runProjectAction: compose.runProjectAction,
    launcherEnvironment: compose.launcherEnvironment,
    transferBlocked: operations.transferBlocked,
    operation: operations.operation,
    blocksProjectAction: operations.blocksProjectAction,
    tasks: operations.tasks,
    cancelTask: operations.cancelTask,
    redact: redactDatabase.text,
    scan: bindings.scanDatabases,
    cleanupReplacedClone,
    removeProfiles: removeDatabaseProfiles,
    removeRegistration: id => databaseRegistry.remove(id),
    record: databaseLog.begin,
    activity: databaseLog.recent,
    recentTasks: databaseLog.recentFor,
    overview: projects => databaseRegistry.overview(projects),
    async guardDevelopmentRemoval(project) {
      await development.guardRemoval(project);
      await cloud.guardRemoval(project);
    },
    async shutdown() {
      await operations.shutdown();
      await databaseLog.pending;
      await databaseRegistry.pending.catch(() => {});
    }
  };
}
