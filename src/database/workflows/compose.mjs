import { commandDiagnostic } from '../../platform/project-diagnostics.mjs';
import { databaseDockerEnvironment } from '../docker/compose.mjs';

export function createComposeWorkflows({ projectDatabase, projectConfig, runtime, bindings, redact }) {
  const { scanDatabases, composeSelection, selectedCompose, verifyRestoreTarget, verifyDatabaseDeletion } =
    bindings;

  async function previewDeletion(project) {
    if (['starting', 'running', 'stopping'].includes(runtime.status(project).status)) {
      throw new Error('Stop the project before deleting its database.');
    }
    const target = await projectDatabase.databaseDeletionTarget(project, projectConfig.ports(project));
    const { volume } = target;
    await verifyDatabaseDeletion(project, target);
    return { volume };
  }

  async function inspect(project, { includeCapabilities, logs, requested }) {
    let selection, services, binding;
    if (project.unmanaged) {
      const { requirements, bindings } = await scanDatabases(project);
      const options = requirements
        .filter(composeSelection)
        .map(item => ({
          id: bindings.find(binding => binding.requirementId === item.id)?.id,
          name: item.key,
          engine: item.engine,
          selection: item
        }))
        .filter(item => item.id);
      services = options.map(({ id, name, engine }) => ({ id, name, engine }));
      const target = requested ? options.find(item => item.id === requested) : options[0];
      if (requested && !target) throw new Error('Choose an available database binding.');
      selection = target?.selection;
      binding = target?.id;
    }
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
      const message = redact(error.message);
      return { services, binding, error: message.split('\n')[0].trim(), diagnostic: commandDiagnostic(message) };
    }
    if (services?.length) Object.assign(result, { services, binding });
    if (includeCapabilities && result.capabilities.restore) {
      try {
        await verifyRestoreTarget(project, result);
      } catch (error) {
        result.capabilities.restore = false;
        result.restoreHint = redact(error.message).split('\n')[0];
      }
    }
    if (includeCapabilities && result.capabilities.delete) {
      try {
        await verifyDatabaseDeletion(project, result);
      } catch (error) {
        result.capabilities.delete = false;
        result.deleteHint = redact(error.message).split('\n')[0];
      }
    }
    delete result.endpoints;
    return result;
  }

  function runProjectAction(project, action, ports, payload, options) {
    if (action === 'database-delete') {
      return projectDatabase.removeDatabase(project, ports, payload.confirmVolume, options.signal, target =>
        verifyDatabaseDeletion(project, target)
      );
    }
    const chooseDatabase =
      payload.bindingId === undefined ? undefined : () => selectedCompose(project, payload.bindingId);
    return projectDatabase.changeDatabase(project, action, ports, { ...options, chooseDatabase });
  }

  async function launcherEnvironment(project, ports, signal) {
    const target = await projectDatabase.databaseTarget(project, ports, signal);
    await target.verifyLauncher();
    return { ...databaseDockerEnvironment(), COMPOSE_FILE: target.config.composeFile };
  }

  return { previewDeletion, inspect, runProjectAction, launcherEnvironment };
}
