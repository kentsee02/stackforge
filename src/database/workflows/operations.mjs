// @ts-check
import { randomUUID } from 'node:crypto';
import { projectPathKey, samePath } from '../../platform/paths.mjs';

/** @typedef {import('../../contracts/project-record.mjs').ProjectRecord} ProjectRecord */
/** @typedef {{ path: string, projectId: string, controller: AbortController, action?: string, id: string, startedAt: string, done?: Promise<unknown>, finished?: boolean, canCancel?: boolean }} DatabaseTaskRecord */

/**
 * @param {{
 *   removals: Map<string, unknown>,
 *   configWrites: Map<string, unknown>,
 *   projectOperationActive: (project: ProjectRecord) => boolean,
 *   isClosing: () => boolean
 * }} options
 */
// Transfers and tracked writes share the same lock state and task registry.
export function createDatabaseOperations({ removals, configWrites, projectOperationActive, isClosing }) {
  /** @type {Map<string, DatabaseTaskRecord>} */
  const databaseWrites = new Map();
  /** @type {DatabaseTaskRecord | undefined} */
  let transfer;

  /** @param {ProjectRecord} project */
  function transferBlocked(project) {
    return isClosing() || resourceBlocked(project);
  }

  /** @param {ProjectRecord} project */
  function resourceBlocked(project) {
    return blocked(project) || removals.has(projectPathKey(project.path));
  }

  /** @param {ProjectRecord} project */
  function initializationBlocked(project) {
    return blocked(project) || removals.size;
  }

  /** @param {ProjectRecord} project */
  function blocked(project) {
    return (
      transfer ||
      databaseWrites.size ||
      configWrites.has(projectPathKey(project.path)) ||
      projectOperationActive(project)
    );
  }

  /** @param {ProjectRecord} project @param {AbortController} controller @param {Promise<unknown>} done @param {string} [action] */
  function trackTransfer(project, controller, done, action) {
    /** @type {DatabaseTaskRecord} */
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

  /** @param {ProjectRecord} project @param {AbortController} controller @param {Promise<unknown>} done @param {string} action @param {boolean} [canCancel] */
  async function trackWrite(project, controller, done, action, canCancel = false) {
    const lockKey = projectPathKey(project.path);
    databaseWrites.set(lockKey, {
      path: project.path,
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

  /** @param {ProjectRecord} project */
  function operation(project) {
    if (databaseWrites.has(projectPathKey(project.path))) return 'databaseInitialization';
    if (transfer && samePath(transfer.path, project.path)) return 'databaseTransfer';
  }

  /** @param {ProjectRecord} project @param {string} [action] */
  function blocksProjectAction(project, action) {
    return Boolean(operation(project)) || (action === 'database-delete' && databaseWrites.size > 0);
  }

  function tasks() {
    return [...databaseWrites.values(), transfer]
      .filter(/** @returns {task is DatabaseTaskRecord} */ task => Boolean(task?.action && !task.finished))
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

  /** @param {string} id */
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
