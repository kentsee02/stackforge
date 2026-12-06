import { randomUUID } from 'node:crypto';
import { projectPathKey, samePath } from '../../platform/paths.mjs';

// Transfers and tracked writes share the same lock state and task registry.
export function createDatabaseOperations({ removals, configWrites, projectOperationActive, isClosing }) {
  const databaseWrites = new Map();
  let transfer;

  function transferBlocked(project) {
    return isClosing() || resourceBlocked(project);
  }

  function resourceBlocked(project) {
    return blocked(project) || removals.has(projectPathKey(project.path));
  }

  function initializationBlocked(project) {
    return blocked(project) || removals.size;
  }

  function blocked(project) {
    return (
      transfer ||
      databaseWrites.size ||
      configWrites.has(projectPathKey(project.path)) ||
      projectOperationActive(project)
    );
  }

  function trackTransfer(project, controller, done, action) {
    const active = {
      path: project.path,
      projectId: project.id,
      controller,
      action,
      id: randomUUID(),
      startedAt: new Date().toISOString()
    };
    active.done = done.finally(() => {
      active.finished = true;
    });
    transfer = active;
    return {
      done: active.done,
      release() {
        if (transfer === active) transfer = undefined;
      }
    };
  }

  async function trackWrite(project, controller, done, action, canCancel = false) {
    const lockKey = projectPathKey(project.path);
    databaseWrites.set(lockKey, {
      done,
      controller,
      action,
      canCancel,
      projectId: project.id,
      id: randomUUID(),
      startedAt: new Date().toISOString()
    });
    try {
      return await done;
    } finally {
      databaseWrites.delete(lockKey);
    }
  }

  async function shutdown() {
    transfer?.controller.abort();
    for (const { controller } of databaseWrites.values()) controller.abort();
    await Promise.allSettled([transfer?.done, ...[...databaseWrites.values()].map(item => item.done)]);
  }

  function operation(project) {
    if (databaseWrites.has(projectPathKey(project.path))) return 'databaseInitialization';
    if (samePath(transfer?.path, project.path)) return 'databaseTransfer';
  }

  function blocksProjectAction(project, action) {
    return Boolean(operation(project)) || (action === 'database-delete' && databaseWrites.size > 0);
  }

  function tasks() {
    return [...databaseWrites.values(), transfer]
      .filter(task => task?.action && !task.finished)
      .map(task => {
        const { id, projectId, action, startedAt, controller, canCancel } = task;
        const stopping = controller.signal.aborted;
        return {
          id,
          projectId,
          action,
          startedAt,
          status: stopping ? 'cancelling' : 'running',
          canCancel: Boolean(canCancel) && !stopping
        };
      });
  }

  function cancelTask(id) {
    const task = [...databaseWrites.values()].find(item => item.id === id && item.canCancel);
    if (!task || task.controller.signal.aborted) return false;
    task.controller.abort();
    return true;
  }

  return {
    transferBlocked,
    resourceBlocked,
    initializationBlocked,
    trackTransfer,
    trackWrite,
    shutdown,
    operation,
    blocksProjectAction,
    tasks,
    cancelTask
  };
}
