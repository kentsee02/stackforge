// @ts-check
import { localInstallation } from '../adapters/local.mjs';
import { executeInitialization, initializationPlan, publicInitializationPlan } from '../initialization.mjs';

/**
 * @param {{
 *   bindings: any,
 *   runtime: any,
 *   databaseRegistry: any,
 *   databaseLog: any,
 *   development: any,
 *   localDatabase: any,
 *   trackWrite: (project: import('../../contracts/project-record.mjs').ProjectRecord, controller: AbortController, done: Promise<any>, action: string, canCancel?: boolean) => Promise<any>,
 *   initializationBlocked: (project: import('../../contracts/project-record.mjs').ProjectRecord) => unknown
 * }} options
 */
export function createInitializationWorkflow({
  bindings,
  runtime,
  databaseRegistry,
  databaseLog,
  development,
  localDatabase,
  trackWrite,
  initializationBlocked
}) {
  const { refreshDatabaseBindings, localDatabaseTarget } = bindings;

  /** @param {import('../../contracts/project-record.mjs').ProjectRecord} project @param {string} action @param {Record<string, any>} payload @param {AbortController} controller */
  return async function localAction(project, action, payload, controller) {
    if (
      action === 'database-initialize' &&
      ['starting', 'running', 'stopping'].includes(runtime.status(project).status)
    ) {
      throw new Error('Stop the project before initializing its database.');
    }
    const work = async () => {
      const activeIds = await refreshDatabaseBindings(project.id);
      const { binding, target } = await localDatabaseTarget(project, payload.bindingId, activeIds);
      const client = await development.client(project, target, controller.signal);
      if (action === 'database-local-check')
        return {
          installation: client
            ? await client.installation(localDatabase.probe)
            : await localInstallation(target, localDatabase)
        };
      const credentials = { user: payload.user, password: payload.password };
      const options = {
        project,
        binding,
        target,
        credentials,
        schema: payload.schema === true,
        command: client?.command ?? localDatabase.command,
        signal: controller.signal
      };
      if (action === 'database-initialization-plan') {
        const inspected = await initializationPlan(options);
        if (inspected.state.fingerprint) await databaseRegistry.verify(binding.instanceId, inspected.state);
        const plan = publicInitializationPlan(inspected);
        if (binding.shared) plan.steps = [];
        return plan;
      }
      const record = databaseLog.begin(project, action, binding.instanceId);
      try {
        const result = await executeInitialization({
          ...options,
          id: payload.planId,
          confirmName: payload.confirmName,
          revalidate: async () => {
            const activeIds = await refreshDatabaseBindings(project.id, true);
            const current = await localDatabaseTarget(project, binding.id, activeIds);
            if (current.binding.shared || JSON.stringify(current.target) !== JSON.stringify(target)) {
              throw new Error('A shared or changed database cannot be initialized.');
            }
          },
          recordMigration: (digest, outcome) =>
            databaseRegistry.migration(project.id, binding.instanceId, digest, outcome),
          recordVerification: state => databaseRegistry.verify(binding.instanceId, state)
        });
        await record('succeeded');
        return result;
      } catch (error) {
        await record(error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'failed');
        throw error;
      }
    };
    if (action === 'database-initialize') {
      if (initializationBlocked(project)) {
        throw new Error('Wait for the current project operation to finish.');
      }
      return trackWrite(project, controller, work(), action);
    }
    return work();
  };
}
