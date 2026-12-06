// @ts-check
import { commandDiagnostic } from '../../platform/project-diagnostics.mjs';
import { databaseDockerEnvironment } from '../docker/compose.mjs';

/**
 * @param {{ projectDatabase: any, projectConfig: any, runtime: any, bindings: any, redact: (text: string) => string }} options
 */
export function createComposeWorkflows({ projectDatabase, projectConfig, runtime, bindings, redact }) {
  const { scanDatabases, composeSelection, selectedCompose, verifyRestoreTarget, verifyDatabaseDeletion } =
    bindings;

  /** @param {import('../../contracts/project-record.mjs').ProjectRecord} project */
  async function previewDeletion(project) {
    if (['starting', 'running', 'stopping'].includes(runtime.status(project).status)) {
      throw new Error('Stop the project before deleting its database.');
    }
    const target = await projectDatabase.databaseDeletionTarget(project, projectConfig.ports(project));
    const { volume } = target;
    await verifyDatabaseDeletion(project, target);
    return { volume };
  }

  /** @param {import('../../contracts/project-record.mjs').ProjectRecord} project @param {{ includeCapabilities: boolean, logs: boolean, requested?: string }} options */
  async function inspect(project, { includeCapabilities, logs, requested }) {
    /** @type {any} */
    let selection;
    /** @type {any[] | undefined} */
    let services;
    /** @type {string | undefined} */
    let binding;
    if (project.unmanaged) {
      const { requirements, bindings: projectBindings } = await scanDatabases(project);
      const options = requirements
        .filter(composeSelection)
        .map((/** @type {any} */ item) => ({
          id: projectBindings.find((/** @type {any} */ entry) => entry.requirementId === item.id)?.id,
          name: item.key,
          engine: item.engine,
          selection: item
        }))
        .filter((/** @type {any} */ item) => item.id);
      services = options.map((/** @type {any} */ { id, name, engine }) => ({ id, name, engine }));
      const target = requested ? options.find((/** @type {any} */ item) => item.id === requested) : options[0];
      if (requested && !target) throw new Error('Choose an available database binding.');
      selection = target?.selection;
      binding = target?.id;
    }
    /** @type {any} */
    let result;
    try {
      result = await projectDatabase.database(
        project,
        projectConfig.ports(project),
        logs,
        includeCapabilities,
        selection
      );
    } catch (error) {
      if ((services?.length ?? 0) < 2) throw error;
      const message = redact(error instanceof Error ? error.message : String(error));
      return { services, binding, error: message.split('\n')[0].trim(), diagnostic: commandDiagnostic(message) };
    }
    if (services?.length) Object.assign(result, { services, binding });
    if (includeCapabilities && result.capabilities.restore) {
      try {
        await verifyRestoreTarget(project, result);
      } catch (error) {
        result.capabilities.restore = false;
        result.restoreHint = redact(error instanceof Error ? error.message : String(error)).split('\n')[0];
      }
    }
    if (includeCapabilities && result.capabilities.delete) {
      try {
        await verifyDatabaseDeletion(project, result);
      } catch (error) {
        result.capabilities.delete = false;
        result.deleteHint = redact(error instanceof Error ? error.message : String(error)).split('\n')[0];
      }
    }
    delete result.endpoints;
    return result;
  }

  /** @param {import('../../contracts/project-record.mjs').ProjectRecord} project @param {string} action @param {Record<string, number>} ports @param {Record<string, any>} payload @param {Record<string, any>} options */
  function runProjectAction(project, action, ports, payload, options) {
    if (action === 'database-delete') {
      return projectDatabase.removeDatabase(
        project,
        ports,
        payload.confirmVolume,
        options.signal,
        (/** @type {unknown} */ target) => verifyDatabaseDeletion(project, target)
      );
    }
    const chooseDatabase =
      payload.bindingId === undefined ? undefined : () => selectedCompose(project, payload.bindingId);
    return projectDatabase.changeDatabase(project, action, ports, { ...options, chooseDatabase });
  }

  /** @param {import('../../contracts/project-record.mjs').ProjectRecord} project @param {Record<string, number>} ports @param {AbortSignal} [signal] */
  async function launcherEnvironment(project, ports, signal) {
    const target = await projectDatabase.databaseTarget(project, ports, signal);
    await target.verifyLauncher();
    return { ...databaseDockerEnvironment(), COMPOSE_FILE: target.config.composeFile };
  }

  return { previewDeletion, inspect, runProjectAction, launcherEnvironment };
}
