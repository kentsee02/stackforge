// @ts-check
import { lstat, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { hasNodeBackend } from '../generation/catalog.mjs';
import {
  installMavenDependencies,
  installNodeDependencies,
  installUvDependencies,
  maven,
  npm,
  restoreDotnetDependencies,
  run,
  throwIfCancelled
} from '../platform/process.mjs';
import { projectPathKey } from '../platform/paths.mjs';
import { commandDiagnostic, pnpmBuildPackages } from '../platform/project-diagnostics.mjs';
import { directoryIdentity } from '../platform/project-identity.mjs';
import { inspectRecordedProject } from '../workspace/project-folder.mjs';
import {
  checkChanged,
  prepareProjectCheck,
  projectCheckId,
  projectChecks,
  projectGitStatus
} from './project-tools.mjs';
import { addProjectLogSecrets, databaseRedactor, redactedProcessOutput } from '../platform/log-redaction.mjs';
import { resolveStartup } from '../workspace/service-directories.mjs';
import { detectDependencyPlan } from './dependency-plan.mjs';

/** @typedef {import('../contracts/project-record.mjs').ProjectRecord} ProjectRecord */
/** @typedef {{ signal: AbortSignal, log: (chunk: string) => void, addDatabaseSecrets: (variables?: Record<string, unknown>) => void, loadLogSecrets: (directory: string) => Promise<void> }} OperationOptions */
/**
 * @typedef {{
 *   id: string,
 *   action: string,
 *   startedAt: string,
 *   kind: 'dependencies' | 'databaseTask' | 'checkTask',
 *   phase: string,
 *   status: string,
 *   controller: AbortController,
 *   log: string,
 *   projectId: string,
 *   error?: string,
 *   diagnostic?: ReturnType<typeof commandDiagnostic>,
 *   finishing?: boolean,
 *   done?: Promise<void>,
 *   installTarget?: { directory: string, cwd: string, identity: ReturnType<typeof directoryIdentity> },
 *   installPlan?: Array<{ directory: string, command: string }>,
 *   buildApproval?: { directory: string, packages: string[], steps?: Array<{ directory: string, command: string }>, command: string }
 * }} OperationTask
 */
/** @typedef {{ active?: OperationTask, dependencies?: OperationTask, databaseTask?: OperationTask, checkTask?: OperationTask }} ProjectOperationEntry */

const logLimit = 64 * 1024;

export class ProjectOperations {
  /** @param {{ command?: typeof run, install?: typeof npm }} [options] */
  constructor({ command = run, install = npm } = {}) {
    this.command = command;
    this.install = install;
    /** @type {Map<string, ProjectOperationEntry>} */
    this.projects = new Map();
    this.closing = false;
  }

  /** @param {ProjectRecord} project */
  active(project) {
    return this.projects.get(projectPathKey(project.path))?.active;
  }

  /**
   * @param {ProjectRecord} project
   * @param {boolean} [includeLogs]
   */
  status(project, includeLogs = false) {
    const entry = this.projects.get(projectPathKey(project.path));
    if (!entry) return {};
    /** @type {{ operation?: OperationTask['kind'], dependencies?: object, databaseTask?: object, checkTask?: object }} */
    const result = { operation: entry.active?.kind };
    if (includeLogs)
      for (const kind of /** @type {const} */ (['dependencies', 'databaseTask', 'checkTask'])) {
        const task = entry[kind];
        if (task)
          result[kind] = {
            status: task.status,
            phase: task.phase,
            log: task.log,
            error: task.error,
            diagnostic: task.diagnostic,
            ...(kind === 'dependencies' && { startedAt: task.startedAt }),
            ...(task.buildApproval && { buildApproval: task.buildApproval })
          };
      }
    return result;
  }

  /** @param {ProjectRecord} project */
  buildApprovalTarget(project) {
    const task = this.projects.get(projectPathKey(project.path))?.dependencies;
    if (task?.status === 'failed' && task.projectId === project.id && task.buildApproval)
      return task.installTarget;
  }

  /**
   * @param {ProjectRecord} project
   * @param {string} action
   * @param {object} [options]
   * @param {string} [options.checkId]
   * @param {Awaited<ReturnType<typeof prepareProjectCheck>>['approval']} [options.approval]
   * @param {string} [options.taskId]
   * @param {string} [options.installPlanId]
   * @param {string} [options.activity]
   * @param {(options: OperationOptions) => Promise<unknown>} [options.runDatabase]
   * @param {(outcome: string, startedAt: string, error?: string) => void | Promise<void>} [options.record]
   * @param {{ write?: (signal: AbortSignal) => Promise<unknown>, start: (options: OperationOptions) => Promise<unknown> }} [options.prepare]
   */
  start(
    project,
    action,
    { checkId, approval, taskId, installPlanId, activity = action, runDatabase, record, prepare } = {}
  ) {
    if (this.closing) throw new Error('StackForge is shutting down.');
    const key = projectPathKey(project.path);
    const entry = this.projects.get(key) ?? {};
    if (entry.active) throw new Error('Wait for the current project operation to finish.');
    /** @type {'dependencies' | 'databaseTask' | 'checkTask'} */
    const kind =
      action === 'install' || action === 'prepare'
        ? 'dependencies'
        : action === 'run-check'
          ? 'checkTask'
          : 'databaseTask';
    if (kind === 'checkTask' && (typeof checkId !== 'string' || !projectCheckId.test(checkId))) {
      throw new Error('Choose an available project check.');
    }
    const controller = new AbortController();
    /** @type {OperationTask} */
    const task = {
      id: taskId ?? randomUUID(),
      action: activity,
      startedAt: new Date().toISOString(),
      kind,
      phase: kind === 'checkTask' ? String(checkId) : action,
      status: 'running',
      controller,
      log: '',
      projectId: project.id
    };
    entry.active = entry[kind] = task;
    this.projects.set(key, entry);
    /** @param {string} chunk */
    const append = chunk => {
      task.log = (task.log + chunk).slice(-logLimit);
    };
    const redact = databaseRedactor(process.env);
    const output = redactedProcessOutput(append, redact);
    /** @type {OperationOptions} */
    const options = {
      signal: controller.signal,
      log: output.write,
      addDatabaseSecrets: redact.add,
      loadLogSecrets: directory => addProjectLogSecrets(redact, directory)
    };
    const work = {
      dependencies: async () => {
        if (project.unmanaged)
          return installPlanId
            ? this.installDetectedDependencies(project, task, options, installPlanId)
            : this.installConfiguredDependencies(project, task, options);
        if (prepare?.write) {
          await prepare.write(options.signal);
          await options.loadLogSecrets(project.path);
          options.log('Created local database configuration.\n');
        }
        await this.installDependencies(project, task, options);
        if (prepare) {
          task.phase = 'prepare-start';
          throwIfCancelled(options.signal);
          await prepare.start(options);
        }
      },
      databaseTask: () => {
        if (!runDatabase) throw new Error('Missing database task runner.');
        return runDatabase(options);
      },
      checkTask: () => {
        if (typeof checkId !== 'string') throw new Error('Choose an available project check.');
        return this.runCheck(project, checkId, options, approval);
      }
    };
    let outcome = 'succeeded';
    task.done = options
      .loadLogSecrets(project.path)
      .then(() => work[kind]())
      .then(() => {
        if (kind === 'dependencies') throwIfCancelled(controller.signal);
      })
      .catch(error => {
        const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined;
        outcome = name === 'AbortError' ? 'cancelled' : 'failed';
        if (outcome === 'failed') {
          const message = redact.text(error instanceof Error ? error.message : String(error));
          const exitCode = error && typeof error === 'object' && 'exitCode' in error ? error.exitCode : undefined;
          task.error =
            kind === 'checkTask' && Number.isInteger(exitCode)
              ? `Check command exited with code ${exitCode}.`
              : message.split('\n')[0].trim();
          output.flush();
          const diagnosis = commandDiagnostic(message + '\n' + task.log.slice(-12000));
          task.diagnostic = diagnosis;
          if (kind === 'dependencies' && diagnosis === 'pnpmBuildApproval' && task.installTarget) {
            const packages = pnpmBuildPackages(message);
            task.buildApproval = {
              directory: task.installTarget.directory,
              packages: packages.length ? packages : pnpmBuildPackages(task.log.slice(-12000)),
              steps: task.installPlan,
              command: process.platform === 'win32' ? 'pnpm.cmd approve-builds' : 'pnpm approve-builds'
            };
          }
        }
      })
      .finally(async () => {
        task.finishing = true;
        output.flush();
        try {
          if (record) await record(outcome, task.startedAt, task.error);
        } finally {
          task.status = outcome;
          entry.active = undefined;
        }
      });
  }

  /**
   * @param {ProjectRecord} project
   * @param {OperationTask['kind']} kind
   */
  cancel(project, kind) {
    const task = this.active(project);
    if (task?.kind !== kind || task.finishing) return;
    task.status = 'cancelling';
    task.controller.abort();
  }

  /** @param {ProjectRecord} project */
  task(project) {
    const task = this.active(project);
    if (!task || task.projectId !== project.id) return;
    const { id, action, status, startedAt, finishing, kind } = task;
    return {
      id,
      action,
      status,
      startedAt,
      canCancel: status === 'running' && !finishing && kind !== 'databaseTask'
    };
  }

  /**
   * @param {ProjectRecord} project
   * @param {string} id
   */
  cancelTask(project, id) {
    const current = this.task(project);
    const active = this.active(project);
    if (current?.id !== id || !current.canCancel || !active) return false;
    this.cancel(project, active.kind);
    return true;
  }

  /** @param {ProjectRecord} project */
  async checks(project) {
    return (await projectChecks(project)).map(({ id, scope, directory, tool, name, command }) => ({
      id,
      scope,
      directory,
      tool,
      name,
      command
    }));
  }

  /** @param {ProjectRecord} project */
  git(project) {
    return projectGitStatus(project, this.command);
  }

  /**
   * @param {ProjectRecord} project
   * @param {string} checkId
   * @param {OperationOptions} options
   * @param {string} [approval]
   */
  async runCheck(project, checkId, options, approval) {
    let { check } = await prepareProjectCheck(project, checkId).catch(error => {
      if (approval) throw new Error(checkChanged);
      throw error;
    });
    throwIfCancelled(options.signal);
    await options.loadLogSecrets(check.cwd);
    if (approval) {
      const reviewed = await prepareProjectCheck(project, checkId, true).catch(() => {
        throw new Error(checkChanged);
      });
      if (reviewed.approval !== approval) throw new Error(checkChanged);
      check = reviewed.check;
    }
    throwIfCancelled(options.signal);
    const config = { ...options, cwd: check.cwd };
    options.log(`[${check.directory}] ${check.command}\n`);
    if (check.tool === 'maven') await maven(check.args, config, this.command, check.wrapper);
    else if (check.tool === 'npm') await npm(['run', check.name], config);
    else if (check.program && !check.shell) await this.command(check.program, check.args, config);
    else await this.command(check.command, [], { ...config, shell: true });
  }

  /**
   * @param {ProjectRecord} project
   * @param {OperationTask} task
   * @param {OperationOptions} options
   */
  async installDependencies(project, task, options) {
    const { directory } = await inspectRecordedProject(project);
    throwIfCancelled(options.signal);
    if (project.frontend !== 'none' || hasNodeBackend(project.backend)) {
      task.phase = 'npm';
      const manifest = await lstat(join(directory, 'package.json')).catch(() => null);
      if (!manifest?.isFile()) throw new Error('The project is missing its package.json file.');
      await installNodeDependencies({ ...options, cwd: directory }, this.install);
    }
    if (project.backend === 'spring') {
      task.phase = 'maven';
      const backend = join(directory, 'backend');
      const wrapper = await lstat(join(backend, process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw')).catch(
        () => null
      );
      if (!wrapper?.isFile() || projectPathKey(await realpath(backend)) !== projectPathKey(backend))
        throw new Error('The project is missing its Maven Wrapper.');
      await options.loadLogSecrets(backend);
      await installMavenDependencies({ ...options, cwd: backend }, this.command);
    }
    if (project.backend === 'fastapi') {
      task.phase = 'uv';
      const backend = join(directory, 'backend');
      const manifest = await lstat(join(backend, 'pyproject.toml')).catch(() => null);
      const environment = await lstat(join(backend, '.venv')).catch(error => {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
      });
      if (
        !manifest?.isFile() ||
        projectPathKey(await realpath(backend)) !== projectPathKey(backend) ||
        (environment && !environment.isDirectory())
      )
        throw new Error('The Python project or its virtual environment has moved or been replaced.');
      await options.loadLogSecrets(backend);
      await installUvDependencies({ ...options, cwd: backend }, this.command);
    }
    if (project.backend === 'aspnet') {
      task.phase = 'dotnet';
      const backend = join(directory, 'backend');
      const solution = await lstat(join(backend, 'StackForge.slnx')).catch(() => null);
      if (!solution?.isFile() || projectPathKey(await realpath(backend)) !== projectPathKey(backend)) {
        throw new Error('The .NET solution is missing or has been replaced.');
      }
      await options.loadLogSecrets(backend);
      await restoreDotnetDependencies({ ...options, cwd: backend }, this.command);
    }
  }

  /**
   * @param {ProjectRecord} project
   * @param {OperationTask} task
   * @param {OperationOptions} options
   */
  async installConfiguredDependencies(project, task, options) {
    const startup = project.startup;
    const services = startup?.services.filter(service => service.installCommand);
    if (!startup || !services?.length) throw new Error('Save an install command before installing dependencies.');
    const { commands } = await resolveStartup(project, services, startup.identity);
    task.phase = 'custom';
    await Promise.all(commands.map(({ cwd }) => options.loadLogSecrets(cwd)));
    for (const { name, directory, cwd, installCommand } of commands) {
      if (!installCommand) continue;
      throwIfCancelled(options.signal);
      options.log(`[${name}]\n`);
      task.installTarget = { directory, cwd, identity: directoryIdentity(await lstat(cwd, { bigint: true })) };
      await this.command(installCommand, [], { ...options, cwd, shell: true });
    }
  }

  /**
   * @param {ProjectRecord} project
   * @param {OperationTask} task
   * @param {OperationOptions} options
   * @param {string} reviewedId
   */
  async installDetectedDependencies(project, task, options, reviewedId) {
    const plan = await detectDependencyPlan(project);
    throwIfCancelled(options.signal);
    if (!plan.steps.length || plan.id !== reviewedId)
      throw new Error('The detected install plan changed. Refresh detection and review it again.');
    const { commands } = await resolveStartup(project, plan.steps, plan.identity);
    task.phase = 'detected';
    task.installPlan = plan.steps.map(({ directory, command }) => ({ directory, command }));
    await Promise.all(commands.map(({ cwd }) => options.loadLogSecrets(cwd)));
    for (const { tool, command, args, directory, executable, wrapper, program, shell, cwd } of commands) {
      throwIfCancelled(options.signal);
      options.log(`[${directory}] ${command}\n`);
      task.installTarget = { directory, cwd, identity: directoryIdentity(await lstat(cwd, { bigint: true })) };
      const config = { ...options, cwd };
      if (tool === 'npm') await this.install(args, config);
      else if (tool === 'Maven') await maven(args, config, this.command, wrapper);
      else if (executable) await this.command(join(cwd, executable), args, config);
      else if (program && !shell) await this.command(program, args, config);
      else await this.command(command, [], { ...config, shell: true });
    }
  }

  async shutdown() {
    this.closing = true;
    const active = [...this.projects.values()]
      .map(entry => entry.active)
      .filter(/** @returns {task is OperationTask} */ task => Boolean(task));
    for (const task of active) task.controller.abort();
    await Promise.all(active.map(task => task.done));
  }
}
