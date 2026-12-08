// @ts-check
import { composeDatabase } from '../generation/catalog.mjs';
import { detectFrameworks } from '../workspace/repository/project-services.mjs';
import { validatePorts } from './project-config.mjs';
import { ProjectRemovalError } from './project-removal.mjs';
import { commandDiagnostic } from '../platform/project-diagnostics.mjs';
import { inspectRecordedProject } from '../workspace/project-folder.mjs';
import { resolveStartup } from '../workspace/service-directories.mjs';
import { validateCustomChecks, validateStartup } from './project-startup.mjs';
import { assertDirectoryIdentity } from '../platform/project-identity.mjs';
import { projectPathKey, samePath } from '../platform/paths.mjs';
import { previewClonePreparation, verifyPreparedClone, writeCloneEnvironment } from './clone-preparation.mjs';

/** @typedef {import('../contracts/project-record.mjs').ProjectRecord} ProjectRecord */
/** @typedef {ReturnType<typeof import('../platform/project-identity.mjs').directoryIdentity>} DirectoryIdentity */
/** @typedef {Partial<Record<'frontend' | 'backend' | 'database', number>>} ProjectPorts */
/** @typedef {import('./project-operations.mjs').ProjectOperations} ProjectOperations */
/** @typedef {import('./project-operations.mjs').OperationOptions} OperationOptions */
/** @typedef {import('./project-runtime.mjs').ProjectRuntime} ProjectRuntime */

const externalActions = new Set([
  'start',
  'stop',
  'startup',
  'install',
  'install-cancel',
  'run-check',
  'check-cancel',
  'check-config',
  'trash',
  'remove',
  'database-start',
  'database-stop',
  'install-terminal'
]);
const busy = 'Wait for the current project operation to finish.';
const launcherOnly = 'This project uses the StackForge launcher.';
/** @param {string} status */
const active = status => ['starting', 'running', 'stopping'].includes(status);
/** @param {unknown} error */
const errorMessage = error => (error instanceof Error ? error.message : String(error));

export class ProjectActionError extends Error {
  /** @param {string} message @param {{ invalid?: boolean, diagnostic?: string }} [options] */
  constructor(message, { invalid = false, diagnostic } = {}) {
    super(message);
    this.invalid = invalid;
    this.diagnostic = diagnostic;
  }
}

/**
 * @param {object} options
 * @param {{
 *   ports: (project: ProjectRecord) => ProjectPorts,
 *   checks: (project: ProjectRecord) => { identity?: DirectoryIdentity, commands?: Array<Record<string, unknown>> } | undefined,
 *   savePorts: (project: ProjectRecord, ports: ProjectPorts) => Promise<void>,
 *   saveChecks: (project: ProjectRecord, config: { identity: DirectoryIdentity, commands: unknown[] } | undefined) => Promise<void>,
 *   saveStartup: (id: string, startup: { identity: DirectoryIdentity, services: unknown[] } | undefined, frameworks: unknown) => Promise<void>
 * }} options.projectConfig
 * @param {ProjectOperations} options.operations
 * @param {ProjectRuntime} options.runtime
 * @param {{ get(key: string): { moving: boolean } | undefined, has(key: string): boolean }} options.removals
 * @param {Map<string, Promise<unknown>>} options.configWrites
 * @param {(project: ProjectRecord, options: { action: string, confirmName?: string }) => Promise<unknown>} options.removeProject
 * @param {(project: ProjectRecord, action: string) => boolean} options.databaseBusy
 * @param {(project: ProjectRecord, action: string, ports: ProjectPorts, payload: Record<string, unknown>, options: OperationOptions) => Promise<unknown>} options.runDatabaseAction
 * @param {(project: ProjectRecord, ports: ProjectPorts, signal: AbortSignal) => Promise<NodeJS.ProcessEnv | undefined>} options.launcherEnvironment
 * @param {(project: ProjectRecord) => Promise<unknown>} options.discoverDatabases
 * @param {(project: ProjectRecord, action: string) => (outcome: string, startedAt: string, error?: string) => void | Promise<void>} options.recordDatabase
 * @param {(project: ProjectRecord, activity: string) => (outcome: string, startedAt: string, error?: string) => void | Promise<void>} options.recordActivity
 * @param {(project: ProjectRecord) => Promise<unknown>} options.syncDatabaseBindings
 * @param {(target: string, mode: string, verify?: () => Promise<void>) => Promise<unknown>} options.openProject
 */
export function createProjectWorkflows({
  projectConfig,
  operations,
  runtime,
  removals,
  configWrites,
  removeProject,
  databaseBusy,
  runDatabaseAction,
  launcherEnvironment,
  discoverDatabases,
  recordDatabase,
  recordActivity,
  syncDatabaseBindings,
  openProject
}) {
  /**
   * @template T
   * @param {ProjectRecord} project
   * @param {() => Promise<T>} work
   * @returns {Promise<T>}
   */
  async function saveSettings(project, work) {
    const lockKey = projectPathKey(project.path);
    const saving = work();
    configWrites.set(lockKey, saving);
    try {
      return await saving;
    } catch (error) {
      throw new ProjectActionError(errorMessage(error), { invalid: true });
    } finally {
      configWrites.delete(lockKey);
    }
  }

  /**
   * @param {ProjectRecord} project
   * @param {unknown} input
   */
  async function changePorts(project, input) {
    if (active(runtime.status(project).status))
      throw new ProjectActionError('Stop the project before changing its ports.');
    return saveSettings(project, async () => {
      const ports = validatePorts(project, input);
      const { manifest } = await inspectRecordedProject(project);
      if (manifest.portConfig !== 1) throw new Error('This project uses an older launcher with fixed app ports.');
      await projectConfig.savePorts(project, ports);
      await syncDatabaseBindings(project).catch(() => {});
      return { ports };
    });
  }

  /**
   * @param {ProjectRecord} project
   * @param {unknown} input
   */
  async function changeChecks(project, input) {
    return saveSettings(project, async () => {
      const commands = validateCustomChecks(input);
      let config;
      if (commands.length) {
        await inspectRecordedProject(project);
        const previous = projectConfig.checks(project)?.identity;
        const { identity } = await resolveStartup(project, commands, previous);
        config = { identity, commands };
      }
      await projectConfig.saveChecks(project, config);
      return { commands };
    });
  }

  /**
   * @param {ProjectRecord} project
   * @param {unknown} input
   */
  async function changeStartup(project, input) {
    if (!project.unmanaged) throw new ProjectActionError(launcherOnly);
    if (active(runtime.status(project).status))
      throw new ProjectActionError('Stop the project before changing its startup configuration.');
    return saveSettings(project, async () => {
      const services = validateStartup(input);
      let startup;
      if (services.length) {
        const { identity } = await resolveStartup(project, services);
        startup = { identity, services };
      }
      const frameworks = await detectFrameworks({ ...project, startup }).catch(() => project.frameworks);
      await projectConfig.saveStartup(project.id, startup, frameworks);
      return { services };
    });
  }

  /**
   * @param {ProjectRecord} project
   * @param {string} action
   * @param {Record<string, unknown>} payload
   * @param {boolean} detectedInstall
   * @param {{ id: string, approval?: NonNullable<Parameters<ProjectOperations['start']>[2]>['approval'], record?: (outcome: string, startedAt: string, error?: string) => void | Promise<void> }} [scheduled]
   */
  function startOperation(project, action, payload, detectedInstall, scheduled) {
    const session = runtime.status(project);
    const inTransition = ['starting', 'stopping'].includes(session.status);
    const isDatabaseAction = action.startsWith('database-');
    if (action === 'database-delete') {
      if (inTransition || session.status === 'running')
        throw new ProjectActionError('Stop the project before deleting its database.');
      if (typeof payload.confirmVolume !== 'string' || !payload.confirmVolume) {
        throw new ProjectActionError('Enter the exact volume name to confirm database deletion.', {
          invalid: true
        });
      }
    }
    if (inTransition || session.status === 'running') {
      if (action === 'install') throw new ProjectActionError('Stop the project before installing dependencies.');
      if (action === 'run-check') throw new ProjectActionError('Stop the project before running checks.');
    }
    if (
      isDatabaseAction &&
      (inTransition || (!project.unmanaged && session.status === 'running' && !session.initialized))
    ) {
      throw new ProjectActionError('Wait for the project to become ready or stop it first.');
    }
    try {
      const target =
        action === 'run-check' ? { ...project, customChecks: projectConfig.checks(project) } : project;
      const checkId = typeof payload.check === 'string' ? payload.check : undefined;
      const activity = action === 'run-check' && checkId ? 'check-' + checkId.split(':').at(-1) : action;
      const ports = projectConfig.ports(project);
      operations.start(target, action, {
        checkId,
        installPlanId: detectedInstall && typeof payload.planId === 'string' ? payload.planId : undefined,
        activity,
        ...(scheduled && { taskId: scheduled.id, approval: scheduled.approval }),
        runDatabase: isDatabaseAction
          ? options => runDatabaseAction(project, action, ports, payload, options)
          : undefined,
        record:
          scheduled?.record ??
          (isDatabaseAction ? recordDatabase(project, action) : recordActivity(project, activity))
      });
      return operations.status(project, true);
    } catch (error) {
      throw new ProjectActionError(errorMessage(error));
    }
  }

  /**
   * @param {ProjectRecord} project
   * @param {string} action
   */
  function changeRuntime(project, action) {
    try {
      if (action === 'start') {
        const ports = projectConfig.ports(project);
        runtime.start(
          project,
          ports,
          !project.unmanaged && composeDatabase(project.database)
            ? signal => launcherEnvironment(project, ports, signal)
            : undefined
        );
      } else runtime.stop(project);
      return runtime.status(project);
    } catch (error) {
      const message = errorMessage(error);
      throw new ProjectActionError(message, { diagnostic: commandDiagnostic(message) });
    }
  }

  /**
   * @param {ProjectRecord} project
   * @param {Record<string, unknown>} payload
   */
  async function prepareClone(project, payload) {
    if (active(runtime.status(project).status))
      throw new ProjectActionError('Stop the project before preparing the clone.');
    return saveSettings(project, async () => {
      const ports = projectConfig.ports(project);
      const plan = await previewClonePreparation(project, { runtime, operations, ports, discoverDatabases });
      if (payload.planId !== plan.planId) throw new Error('The preparation plan changed. Review it again.');
      if (plan.items.some(item => item.status === 'attention'))
        throw new Error('Resolve the preparation checks that need attention.');
      if (plan.terms && payload.acceptSqlServerTerms !== true)
        throw new Error('Accept the SQL Server Developer license terms.');
      operations.start(project, 'prepare', {
        record: recordActivity(project, 'install'),
        prepare: {
          ...(plan.createEnvironment && { write: signal => writeCloneEnvironment(project, signal) }),
          async start(options) {
            changeRuntime(project, 'start');
            await verifyPreparedClone(project, runtime, options);
          }
        }
      });
      return operations.status(project, true);
    });
  }

  /** @param {ProjectRecord} project */
  async function openBuildApprovalTerminal(project) {
    const target = operations.buildApprovalTarget(project);
    if (!target)
      throw new ProjectActionError('Run dependency installation to get the current build approval request.');
    const changed = 'The installation directory changed. Run dependency installation again.';
    const verify = async () => {
      if (removals.has(projectPathKey(project.path)) || operations.buildApprovalTarget(project) !== target)
        throw new Error(changed);
      const {
        commands: [resolved]
      } = await resolveStartup(project, [target]);
      if (!samePath(resolved.cwd, target.cwd)) throw new Error(changed);
      await assertDirectoryIdentity(resolved.cwd, target.identity, changed);
    };
    try {
      await verify();
      await openProject(target.cwd, 'terminal', verify);
      return { opened: true };
    } catch (error) {
      throw new ProjectActionError(errorMessage(error));
    }
  }

  /**
   * @param {ProjectRecord} project
   * @param {string} action
   * @param {Record<string, unknown>} payload
   * @param {{ id: string, approval?: NonNullable<Parameters<ProjectOperations['start']>[2]>['approval'], record?: (outcome: string, startedAt: string, error?: string) => void | Promise<void> }} [scheduled]
   */
  return async function execute(project, action, payload, scheduled) {
    if (databaseBusy(project, action)) throw new ProjectActionError(busy);
    if (project.unmanaged && !externalActions.has(action))
      throw new ProjectActionError('This action requires a StackForge project.');
    if (project.unmanaged && action === 'start' && !project.startup?.services.some(service => service.command)) {
      throw new ProjectActionError('Save a startup configuration before starting this project.');
    }
    const detectedInstall = Boolean(project.unmanaged && action === 'install' && payload.mode === 'detected');
    if (detectedInstall && (typeof payload.planId !== 'string' || !/^[a-f0-9]{64}$/.test(payload.planId))) {
      throw new ProjectActionError('Review the detected install plan before running it.', { invalid: true });
    }
    if (
      project.unmanaged &&
      action === 'install' &&
      !detectedInstall &&
      !project.startup?.services.some(service => service.installCommand)
    ) {
      throw new ProjectActionError('Save an install command before installing dependencies.');
    }
    const lockKey = projectPathKey(project.path);
    const removal = removals.get(lockKey);
    if (removal)
      throw new ProjectActionError(removal.moving ? 'Wait for the project to finish moving to the trash.' : busy);
    if (configWrites.has(lockKey)) throw new ProjectActionError('Wait for the project settings to finish saving.');
    if (action === 'install-cancel' || action === 'check-cancel') {
      operations.cancel(project, action === 'install-cancel' ? 'dependencies' : 'checkTask');
      return operations.status(project, true);
    }
    if (action !== 'stop' && operations.active(project)) throw new ProjectActionError(busy);
    if (action === 'prepare') return prepareClone(project, payload);
    if (action === 'install-terminal') return openBuildApprovalTerminal(project);
    if (action === 'install' || action === 'run-check' || action.startsWith('database-'))
      return startOperation(project, action, payload, detectedInstall, scheduled);
    if (action === 'ports') return changePorts(project, payload.ports);
    if (action === 'check-config') return changeChecks(project, payload.commands);
    if (action === 'startup') return changeStartup(project, payload.services);
    if (action === 'trash' || action === 'remove') {
      try {
        return await removeProject(project, {
          action,
          confirmName: typeof payload.confirmName === 'string' ? payload.confirmName : undefined
        });
      } catch (error) {
        if (!(error instanceof ProjectRemovalError)) throw error;
        throw new ProjectActionError(error.message, { invalid: error.reason === 'invalid-request' });
      }
    }
    return changeRuntime(project, action);
  };
}
