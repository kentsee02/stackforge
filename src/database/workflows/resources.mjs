import { saveDatabaseEnvironment } from '../environment.mjs';
import { postgresSetup } from '../prisma-setup.mjs';

export function createResourceWorkflow({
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
}) {
  const { refreshDatabaseBindings, resourceBinding } = bindings;

  return async function resourceAction(project, action, payload, controller) {
    if (resourceBlocked(project)) {
      throw new Error('Wait for the current project operation to finish.');
    }
    if (action === 'database-cloud') {
      const { mode } = payload;
      if (
        ![
          'authorize',
          'disconnect',
          'preview',
          'create',
          'refresh',
          'start',
          'suspend',
          'save',
          'delete-preview',
          'delete'
        ].includes(mode)
      ) {
        throw new Error('Choose a cloud database operation.');
      }
      if (['preview', 'delete-preview'].includes(mode)) return cloud.action(project, payload, controller.signal);
      if (
        ['suspend', 'save', 'delete'].includes(mode) &&
        ['starting', 'running', 'stopping'].includes(runtime.status(project).status)
      ) {
        throw new Error('Stop the project before changing its cloud database.');
      }
      const activity = 'database-cloud-' + mode;
      const record = databaseLog.begin(project, activity);
      const done = cloud.action(project, payload, controller.signal).then(
        async result => {
          await record('succeeded');
          return result;
        },
        async error => {
          await record(controller.signal.aborted ? 'cancelled' : 'failed');
          throw error;
        }
      );
      return trackWrite(project, controller, done, activity);
    }
    if (Object.hasOwn(migrations, action)) return migrations[action](project, payload, controller, action);
    if (
      action === 'database-sqlite-create' &&
      ['starting', 'running', 'stopping'].includes(runtime.status(project).status)
    ) {
      throw new Error('Stop the project before initializing its database.');
    }
    const setupWrites =
      action === 'database-postgres-setup' && ['create', 'save', 'migrate'].includes(payload.mode);
    const developmentWrite = action === 'database-development' && payload.mode !== 'preview';
    const setupActivity = setupWrites
      ? { migrate: 'database-migrate', create: 'database-initialize', save: 'database-connection-config' }[
          payload.mode
        ]
      : undefined;
    const activity =
      setupActivity ??
      (developmentWrite && ['create', 'start', 'stop', 'save', 'delete'].includes(payload.mode)
        ? action + '-' + payload.mode
        : action === 'database-remote-profile' && ['save', 'remove'].includes(payload.mode)
          ? action + '-' + payload.mode
          : action === 'database-sqlite-create'
            ? 'database-initialize'
            : action === 'database-connection-config'
              ? action
              : undefined);
    if (action === 'database-development' && !developmentWrite)
      return development.action(project, payload, controller.signal);
    if (
      (action === 'database-connection-config' || setupWrites || developmentWrite) &&
      ['starting', 'running', 'stopping'].includes(runtime.status(project).status)
    ) {
      throw new Error(
        developmentWrite
          ? 'Stop the project before changing its dedicated database.'
          : 'Stop the project before saving its database connection.'
      );
    }
    async function recordWrite(name, write, instanceId) {
      const record = databaseLog.begin(project, name, instanceId);
      try {
        const result = await write();
        await record('succeeded');
        return result;
      } catch (error) {
        await record(controller.signal.aborted ? 'cancelled' : 'failed');
        throw error;
      }
    }
    const done = (async () => {
      if (action === 'database-development') {
        const write = () => development.action(project, payload, controller.signal);
        return developmentWrite ? recordWrite(action + '-' + payload.mode, write) : write();
      }
      if (action === 'database-connection-config') {
        return recordWrite(action, () => saveDatabaseEnvironment(project, payload, controller.signal));
      }
      if (action === 'database-postgres-setup') {
        const verifyTarget = async target => {
          const activeIds = await refreshDatabaseBindings(project.id, true);
          if (databaseRegistry.usesEndpoint(project.id, target, activeIds)) {
            throw new Error(
              'Another project uses this PostgreSQL database. Choose a separate database for guided setup.'
            );
          }
        };
        const record = setupActivity ? databaseLog.begin(project, setupActivity) : undefined;
        try {
          const result = await postgresSetup({
            project,
            payload,
            command: localDatabase.command,
            prismaCommand: databaseAdapters.prismaCommand,
            resolveClient: target => development.client(project, target, controller.signal),
            installation: { ...localDatabase, directory: stagingRoot },
            signal: controller.signal,
            verifyTarget
          });
          await record?.(['check', 'configure', 'ready'].includes(result.status) ? 'succeeded' : 'failed');
          return result;
        } catch (error) {
          await record?.(controller.signal.aborted ? 'cancelled' : 'failed');
          throw error;
        }
      }
      if (action === 'database-local-status')
        return resources.testLocalConnection(
          project,
          await resourceBinding(project, payload.bindingId, 'local'),
          controller.signal,
          payload.directory
        );
      const binding = await resourceBinding(
        project,
        payload.bindingId,
        action === 'database-remote-profile' ? 'remote' : 'sqlite'
      );
      if (action === 'database-remote-profile') {
        const write = () => resources.profile(project, binding, payload, controller.signal);
        return ['save', 'remove'].includes(payload.mode)
          ? recordWrite(action + '-' + payload.mode, write, binding.instanceId)
          : write();
      }
      if (action === 'database-sqlite-inspect')
        return resources.inspectSqlite(project, binding, controller.signal);
      if (payload.confirmPath !== binding.instance.path)
        throw new Error('Type the exact SQLite file path to confirm creation.');
      return recordWrite(
        'database-initialize',
        () => resources.createSqlite(project, binding, undefined, controller.signal),
        binding.instanceId
      );
    })();
    return trackWrite(project, controller, done, activity);
  };
}
