import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomicJson } from '../platform/atomic-file.mjs';
import { recentOperationLimit } from '../platform/operation-journal.mjs';
import { checkChanged, projectCheckId } from './project-tools.mjs';

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const pendingFile = /^([a-f\d-]{36})\.waiting\.json$/;
const claimedFile = /^([a-f\d-]{36})\.(\d{1,10})\.claimed\.json$/;
const activeClaim = /^([a-f\d-]{36})\.claimed\.json$/;
const finishedFile = /^([a-f\d-]{36})\.(\d{1,15})\.finished\.json$/;
const unavailable = 'Scheduled checks require saved StackForge state.';
const invalid = 'Choose an available check and a future date and time.';
const stale = 'The schedule preview expired. Review the check again.';
const timestamp = value => {
  if (typeof value !== 'string') return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString() === value;
};
const waitingName = id => `${id}.waiting.json`;
const claimedName = id => `${id}.claimed.json`;
const actionFor = checkId => 'check-' + checkId.split(':').at(-1);

function processExited(pid) {
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

export function createScheduledChecks({
  directory,
  projects,
  prepare,
  canDispatch,
  dispatch,
  now = Date.now,
  interval = 1000,
  finishedLimit = 200
}) {
  const ready = directory
    ? mkdir(directory, { recursive: true, mode: 0o700 }).then(
        () => true,
        () => false
      )
    : Promise.resolve(false);
  const previews = new Map();
  const settling = new Map();
  let timer,
    polling,
    closing = false,
    storageError = false;

  async function names() {
    return (await ready) ? readdir(directory) : [];
  }

  async function read(name, id) {
    const path = join(directory, name);
    const info = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!info || !info.isFile() || info.size > 8192) return;
    try {
      const task = JSON.parse(await readFile(path, 'utf8'));
      if (
        task?.version === 1 &&
        task.id === id &&
        uuid.test(id) &&
        typeof task.projectId === 'string' &&
        uuid.test(task.projectId) &&
        typeof task.name === 'string' &&
        typeof task.checkId === 'string' &&
        projectCheckId.test(task.checkId) &&
        typeof task.approval === 'string' &&
        /^[a-f\d]{64}$/.test(task.approval) &&
        timestamp(task.runAt) &&
        timestamp(task.createdAt)
      )
        return task;
    } catch (error) {
      if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') throw error;
    }
  }

  function write(name, record) {
    return writeAtomicJson(join(directory, name), record);
  }

  async function move(from, to) {
    try {
      await rename(join(directory, from), join(directory, to));
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }

  async function remove(name) {
    await unlink(join(directory, name)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }

  async function claim(task) {
    const path = claimedName(task.id);
    const temporary = join(directory, randomUUID() + '.tmp');
    try {
      await writeFile(temporary, JSON.stringify({ ...task, claimedBy: process.pid }), {
        mode: 0o600,
        flag: 'wx',
        flush: true
      });
      try {
        // Windows can resolve the same source file in two competing renames. Linking to one fixed name is exclusive.
        await link(temporary, join(directory, path));
      } catch (error) {
        if (error.code === 'EEXIST') return false;
        throw error;
      }
      const waiting = await read(waitingName(task.id), task.id);
      if (!waiting) {
        await remove(path);
        return false;
      }
      await remove(waitingName(task.id));
      return true;
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  async function requeue(path, task) {
    await write(waitingName(task.id), task);
    await remove(path);
  }

  async function schedule({ mode, projectId, checkId, runAt, previewId }) {
    if (!(await ready)) throw new Error(unavailable);
    const project = projects().find(item => item.id === projectId);
    if (!project) throw new Error('This project was not found in StackForge.');
    if (mode === 'preview') {
      if (
        typeof checkId !== 'string' ||
        !projectCheckId.test(checkId) ||
        !timestamp(runAt) ||
        Date.parse(runAt) <= now()
      )
        throw new Error(invalid);
      const { check, approval } = await prepare(project, checkId);
      const id = randomUUID();
      for (const [key, value] of previews) if (value.expires <= now()) previews.delete(key);
      if (previews.size >= 64) previews.delete(previews.keys().next().value);
      const record = {
        version: 1,
        id,
        projectId,
        name: project.name,
        checkId,
        approval,
        runAt,
        createdAt: new Date(now()).toISOString()
      };
      previews.set(id, { record, expires: Math.min(now() + 5 * 60_000, Date.parse(runAt)) });
      return {
        previewId: id,
        project: project.name,
        command: check.command,
        directory: check.directory,
        runAt,
        ...(check.script && { script: check.script })
      };
    }
    const preview = previews.get(previewId);
    if (mode !== 'confirm' || !preview || preview.record.projectId !== projectId) throw new Error(stale);
    if (preview.confirmation) return preview.confirmation;
    if (preview.expires <= now()) throw new Error(stale);
    preview.confirmation = (async () => {
      const { record } = preview;
      const { approval } = await prepare(project, record.checkId).catch(() => {
        throw new Error(checkChanged);
      });
      if (approval !== record.approval) throw new Error(checkChanged);
      if (closing || preview.expires <= now()) throw new Error(stale);
      await write(waitingName(record.id), record);
      return { id: record.id, runAt: record.runAt };
    })().catch(error => {
      previews.delete(previewId);
      throw error;
    });
    return preview.confirmation;
  }

  async function saveOutcome(path, record) {
    try {
      await write(`${record.id}.${Date.parse(record.finishedAt)}.finished.json`, record);
      await remove(path);
      settling.delete(path);
      return true;
    } catch {
      storageError = true;
      return false;
    }
  }

  async function pruneFinished(files) {
    const finished = files
      .filter(name => finishedFile.test(name))
      .sort((a, b) => Number(finishedFile.exec(b)[2]) - Number(finishedFile.exec(a)[2]));
    for (const staleFile of finished.slice(finishedLimit)) await remove(staleFile);
  }

  function finish(path, task, status, startedAt, reason) {
    const record = {
      ...task,
      status,
      startedAt: startedAt ?? task.createdAt,
      finishedAt: new Date(now()).toISOString(),
      ...(reason && { reason })
    };
    settling.set(path, record);
    return saveOutcome(path, record);
  }

  async function cancel(id) {
    if (!(await ready) || !uuid.test(id)) return false;
    const from = waitingName(id);
    const path = claimedName(id);
    const task = await read(from, id);
    if (!task || !(await claim(task))) return false;
    await finish(path, task, 'cancelled');
    return true;
  }

  async function tick() {
    let outcomeFailed = false;
    for (const [path, task] of settling) {
      if (!(await saveOutcome(path, task))) outcomeFailed = true;
    }
    const files = await names();
    await pruneFinished(files);
    const done = new Set(files.map(name => finishedFile.exec(name)?.[1]).filter(Boolean));
    for (const path of files) {
      if (closing) return;
      const active = activeClaim.exec(path);
      if (active) {
        const [, id] = active;
        const task = await read(path, id);
        if (Number.isSafeInteger(task?.claimedBy) && task.claimedBy > 0 && processExited(task.claimedBy)) {
          await remove(waitingName(id));
          if (done.has(id)) await remove(path);
          else
            await finish(
              path,
              task,
              'failed',
              undefined,
              'Interrupted scheduled check. Review it before running again.'
            );
        }
      }
      const claimed = claimedFile.exec(path);
      if (claimed && processExited(claimed[2])) {
        const [, id] = claimed;
        if (done.has(id)) await unlink(join(directory, path)).catch(() => {});
        else {
          const recovery = `${id}.${process.pid}.claimed.json`;
          if (await move(path, recovery)) {
            const task = await read(recovery, id);
            if (task)
              await finish(
                recovery,
                task,
                'failed',
                undefined,
                'Interrupted scheduled check. Review it before running again.'
              );
          }
        }
      }
    }
    const waiting = (
      await Promise.all(
        files.flatMap(name => {
          const id = pendingFile.exec(name)?.[1];
          return id ? [read(name, id)] : [];
        })
      )
    )
      .filter(task => task && Date.parse(task.runAt) <= now())
      .sort((a, b) => a.runAt.localeCompare(b.runAt));
    for (const task of waiting) {
      if (closing) return;
      const path = claimedName(task.id);
      const project = projects().find(item => item.id === task.projectId);
      if ((project && !canDispatch(project)) || !(await claim(task))) continue;
      if (closing || (project && !canDispatch(project))) {
        await requeue(path, task);
        continue;
      }
      if (!project) {
        await finish(path, task, 'failed', undefined, 'The scheduled project is no longer registered.');
        continue;
      }
      try {
        await dispatch(project, task, (outcome, startedAt, error) =>
          finish(
            path,
            task,
            outcome,
            startedAt,
            outcome === 'failed'
              ? error === checkChanged
                ? checkChanged
                : 'Check failed. Open the project to review the output.'
              : undefined
          )
        );
      } catch {
        if (closing || !canDispatch(project)) await requeue(path, task);
        else await finish(path, task, 'failed', undefined, checkChanged);
      }
    }
    if (!closing && !outcomeFailed && settling.size === 0) storageError = false;
  }

  function start() {
    if (!directory || timer || closing) return;
    const poll = () => {
      if (!closing && !polling)
        polling = tick()
          .catch(() => {
            storageError = true;
          })
          .finally(() => {
            polling = undefined;
          });
    };
    timer = setInterval(poll, interval);
    timer.unref();
    poll();
  }

  async function snapshot(projectId) {
    const files = await names();
    const registered = new Map(projects().map(project => [project.id, project.name]));
    const finished = files
      .filter(name => finishedFile.test(name))
      .sort((a, b) => Number(finishedFile.exec(b)[2]) - Number(finishedFile.exec(a)[2]));
    const rows = [];
    for (const name of finished) {
      const task = await read(name, finishedFile.exec(name)[1]);
      if (
        !task ||
        (projectId && task.projectId !== projectId) ||
        !['succeeded', 'cancelled', 'failed'].includes(task.status) ||
        !timestamp(task.finishedAt)
      )
        continue;
      rows.push(task);
      if (rows.length === recentOperationLimit) break;
    }
    const pending = projectId
      ? []
      : await Promise.all(
          files.flatMap(name => {
            const id = pendingFile.exec(name)?.[1];
            return id ? [read(name, id)] : [];
          })
        );
    const toRow = ({ id, projectId: project, name, checkId, status, startedAt, finishedAt, runAt, reason }) => ({
      id,
      projectId: project,
      name: registered.get(project) ?? name,
      action: actionFor(checkId),
      status: status ?? 'scheduled',
      startedAt: startedAt ?? runAt,
      scheduledAt: runAt,
      canCancel: !status,
      ...(finishedAt && { finishedAt }),
      ...(reason && { reason }),
      ...(!registered.has(project) && { projectMissing: true })
    });
    return {
      scheduled: pending
        .filter(Boolean)
        .sort((a, b) => a.runAt.localeCompare(b.runAt))
        .map(toRow),
      history: rows.map(toRow),
      unavailable: Boolean(directory && !(await ready)) || storageError
    };
  }

  async function shutdown() {
    closing = true;
    clearInterval(timer);
    await polling;
  }

  return { start, schedule, cancel, snapshot, shutdown };
}
