import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { defaultRetainedJobs, JobStore } from './job-store.mjs';
import { absoluteDirectory } from '../platform/paths.mjs';
import { cancelled, throwIfCancelled } from '../platform/process.mjs';
import { assertDirectoryIdentity, recordedIdentity } from '../platform/project-identity.mjs';

const pathKey = path => (process.platform === 'win32' ? path.toLowerCase() : path);
const attemptId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const taskTime = (value, fallback) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : fallback;

export class Jobs {
  constructor({
    directory,
    generate,
    check,
    publish,
    relocatedPath = /** @type {(id: string) => string | undefined} */ (() => undefined),
    isProjectHidden = /** @type {(id: string) => boolean} */ (() => false),
    maxRetainedJobs = defaultRetainedJobs
  }) {
    this.store = new JobStore(directory);
    this.generate = generate;
    this.check = check;
    this.publish = publish;
    this.relocatedPath = relocatedPath;
    this.isProjectHidden = isProjectHidden;
    this.maxRetainedJobs = maxRetainedJobs;
    this.records = new Map();
    this.controllers = new Map();
    this.executions = new Map();
    this.pruneQueue = Promise.resolve();
    this.ready = this.store.load().then(records => {
      for (const record of records) this.records.set(record.job.id, record);
    });
  }

  prune() {
    const run = this.pruneQueue
      .catch(() => {})
      .then(async () => {
        if (!Number.isInteger(this.maxRetainedJobs) || this.maxRetainedJobs < 0) return [];
        const activeProjects = new Set(
          this.projects()
            .filter(project => !this.isProjectHidden(project.id))
            .map(project => project.id)
        );
        const eligible = [...this.records.entries()]
          .filter(
            ([id, record]) =>
              !this.controllers.has(id) &&
              !['running', 'cancelling'].includes(record.job.status) &&
              !activeProjects.has(id)
          )
          .sort(([, a], [, b]) => Date.parse(a.job.createdAt) - Date.parse(b.job.createdAt));
        const excess = eligible.length - this.maxRetainedJobs;
        if (excess <= 0) return [];
        const victims = eligible.slice(0, excess).map(([id]) => id);
        for (const id of victims) this.records.delete(id);
        await Promise.allSettled(victims.map(id => this.store.remove(id)));
        return victims;
      });
    this.pruneQueue = run.then(() => {});
    return run;
  }

  get busy() {
    return this.controllers.size > 0;
  }

  view(id) {
    const record = this.records.get(id);
    if (!record) return;
    const { job, options, checkpoint } = record;
    const moved = this.relocatedPath(id);
    return {
      ...job,
      ...(moved && job.result && { result: { ...job.result, path: moved } }),
      options,
      canResume: ['failed', 'cancelled'].includes(job.status),
      completed: checkpoint.completed ?? [],
      retainedPath: checkpoint.promoted ? (moved ?? resolve(options.parentDir, options.name)) : checkpoint.staging
    };
  }

  async openProject(id, action, open) {
    const record = this.records.get(id);
    if (record?.job.status !== 'complete' || !record.job.result?.path)
      throw new Error('The local project is not ready to open.');
    const { path, verify } = await this.verifyProject(record);
    await open(path, action, verify);
  }

  async verifyProject({ job, options, checkpoint }) {
    const expected = resolve(options.parentDir, options.name);
    const actual = absoluteDirectory(job.result?.path);
    if (pathKey(actual) !== pathKey(expected))
      throw new Error('The recorded project location does not match this task.');
    const identity = recordedIdentity(checkpoint.folderIdentity);
    if (!identity)
      throw new Error(
        'This task has no recorded folder identity. Manage the folder in Projects or import its new location if it was moved.'
      );
    const path = this.relocatedPath(job.id) ?? expected;
    const verify = () =>
      assertDirectoryIdentity(
        path,
        identity,
        'The project folder is missing or has been replaced. Re-import the original folder if it was moved.'
      );
    await verify();
    return { path, verify };
  }

  list() {
    return [...this.records.values()]
      .reverse()
      .slice(0, 30)
      .map(({ job, options }) => ({
        id: job.id,
        name: options.name,
        status: job.status,
        step: job.step,
        createdAt: job.createdAt
      }));
  }

  taskRows() {
    const active = [],
      recent = [];
    for (const { job, options, finalizing } of this.records.values()) {
      const publishing = job.retryKind === 'publish';
      const running = this.controllers.has(job.id);
      const status =
        job.status === 'complete'
          ? job.result?.remote?.status === 'failed'
            ? 'partially-completed'
            : 'succeeded'
          : job.status;
      const createdAt = taskTime(job.createdAt);
      const row = {
        id: typeof job.attemptId === 'string' && attemptId.test(job.attemptId) ? job.attemptId : job.id,
        jobId: job.id,
        name: options.name,
        status,
        action: publishing ? 'publish-project' : 'create-project',
        startedAt: taskTime(job.startedAt, createdAt)
      };
      if (running) active.push({ ...row, canCancel: status === 'running' && !finalizing });
      else recent.push({ ...row, finishedAt: taskTime(job.updatedAt, createdAt) });
    }
    return { active, recent };
  }

  async cancelTask(id) {
    for (const jobId of this.controllers.keys()) {
      const record = this.records.get(jobId);
      if (record?.job.attemptId !== id || record.finalizing || record.job.status !== 'running') continue;
      await this.cancel(jobId);
      return true;
    }
    return false;
  }

  projects() {
    const projects = new Map();
    for (const { job, options, checkpoint } of [...this.records.values()].reverse()) {
      if (typeof job.result?.path !== 'string' || (job.status !== 'complete' && job.retryKind !== 'publish'))
        continue;
      const path = resolve(options.parentDir, options.name);
      const key = pathKey(path);
      const recorded = pathKey(job.result.path);
      if (key !== recorded || projects.has(key)) continue;
      const { name, frontend, backend, database } = options;
      projects.set(key, {
        id: job.id,
        name,
        path,
        frontend,
        backend,
        database,
        folderIdentity: recordedIdentity(checkpoint.folderIdentity)
      });
    }
    return [...projects.values()];
  }

  async persist(record) {
    record.job.updatedAt = new Date().toISOString();
    await this.store.save(record.job, record.options, record.checkpoint);
  }

  async create(options) {
    if (this.busy) throw new Error('A task is running. Wait for it or cancel it first.');
    const job = {
      id: randomUUID(),
      name: options.name,
      status: 'running',
      progress: 0,
      step: 'Preflight checks',
      logs: [],
      createdAt: new Date().toISOString()
    };
    const record = { job, options, checkpoint: {} };
    this.records.set(job.id, record);
    await this.start(record);
    return job.id;
  }

  async retry(id, publicationOnly = false) {
    const record = this.records.get(id);
    if (!record) throw new Error('Cannot find this creation task.');
    if (this.busy) throw new Error('A task is running. Wait for it or cancel it first.');
    if (
      publicationOnly
        ? record.job.result?.remote?.status !== 'failed'
        : !['failed', 'cancelled'].includes(record.job.status)
    )
      throw new Error('This task cannot be retried right now.');
    await this.start(record, publicationOnly || record.job.retryKind === 'publish');
    return id;
  }

  async cancel(id) {
    const record = this.records.get(id);
    const controller = this.controllers.get(id);
    if (!record || !controller || record.finalizing) throw new Error('This task is not running.');
    if (record.job.status === 'cancelling') return;
    if (record.job.status !== 'running') throw new Error('This task is not running.');
    record.job.status = 'cancelling';
    record.job.step = 'Stopping download and installation processes…';
    controller.abort();
    await this.persist(record);
  }

  async start(record, publicationOnly = false) {
    const { job } = record;
    const controller = new AbortController();
    this.controllers.set(job.id, controller);
    job.status = 'running';
    job.error = undefined;
    job.environment = undefined;
    job.attemptId = randomUUID();
    job.startedAt = new Date().toISOString();
    job.retryKind = publicationOnly ? 'publish' : 'create';
    job.step = publicationOnly
      ? 'Retry GitHub publishing'
      : record.checkpoint.staging
        ? 'Resuming unfinished creation steps'
        : 'Preflight checks';
    const saved = this.persist(record);
    const execution = saved.then(
      () => this.execute(record, controller, publicationOnly),
      error => {
        job.status = 'failed';
        job.error = error.message;
        this.controllers.delete(job.id);
        this.executions.delete(job.id);
      }
    );
    this.executions.set(job.id, execution);
    await saved;
  }

  async execute(record, controller, publicationOnly) {
    const { job, options, checkpoint } = record;
    const signal = controller.signal;
    let outcome;
    const report = event => {
      if (event.type === 'step') {
        job.step = event.message;
        job.progress = event.progress;
        job.phase = event.phase;
      }
      job.logs.push(event.message.slice(-8000));
      if (job.logs.length > 300) job.logs.shift();
    };
    try {
      throwIfCancelled(signal);
      if (publicationOnly) {
        const { path, verify } = await this.verifyProject(record);
        throwIfCancelled(signal);
        job.result.remote = await this.publish(path, options, report, { signal, verifyProject: verify });
      } else {
        if (!checkpoint.staging && !checkpoint.promoted) {
          const environment = await this.check(options, { signal });
          throwIfCancelled(signal);
          job.environment = environment;
          if (!environment.canCreate) {
            throw new Error(
              'Preflight checks failed. Fix the environment and resume, or start a new task with another configuration.'
            );
          }
        }
        job.result = await this.generate(options, report, {
          checkpoint,
          signal,
          onCheckpoint: () => this.persist(record)
        });
      }
      throwIfCancelled(signal);
      outcome = {
        status: 'complete',
        progress: 100,
        step:
          job.result?.remote?.status === 'failed'
            ? 'Local project created. GitHub publishing is incomplete.'
            : 'Project has been created'
      };
    } catch (error) {
      if (signal.aborted || error.name === 'AbortError') {
        outcome = {
          status: 'cancelled',
          error: cancelled().message,
          step: 'Cancelled. You can resume unfinished steps.'
        };
      } else if (publicationOnly) {
        job.result.remote = { status: 'failed', error: error.message };
        outcome = { status: 'complete', step: 'Local project preserved. GitHub publishing is incomplete.' };
      } else {
        outcome = {
          status: 'failed',
          error: error.message,
          step: 'Creation incomplete. Retry from the failed step.'
        };
      }
      if (!publicationOnly && checkpoint.result) job.result = checkpoint.result;
    } finally {
      record.finalizing = true;
      const terminal = { ...job, ...outcome };
      try {
        await this.persist({ ...record, job: terminal });
      } catch (error) {
        job.logs.push('Cannot save task record: ' + error.message);
      }
      Object.assign(job, terminal);
      record.finalizing = false;
      this.controllers.delete(job.id);
      this.executions.delete(job.id);
      await this.prune().catch(() => {});
    }
  }

  async shutdown() {
    for (const controller of this.controllers.values()) controller.abort();
    await Promise.allSettled(this.executions.values());
    await this.pruneQueue.catch(() => {});
    await Promise.allSettled(this.store.pending.values());
  }
}
