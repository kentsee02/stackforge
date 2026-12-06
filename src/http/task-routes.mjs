import { recentOperationLimit } from '../platform/operation-journal.mjs';
import { send } from './response.mjs';

const taskId = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function createTaskRoutes({ projects, jobs, operations, database, activity, scheduledChecks }) {
  async function snapshot(limit = recentOperationLimit) {
    const registered = new Map(projects().map(project => [project.id, project]));
    const ids = new Set(registered.keys());
    const sources = await Promise.allSettled([
      activity.recentFor(ids),
      database.recentTasks(ids),
      scheduledChecks.snapshot()
    ]);
    const generated = jobs.taskRows();
    const projectRows = rows =>
      rows.flatMap(row => {
        const project = registered.get(row.projectId);
        return project ? [{ ...row, name: project.name }] : [];
      });
    const projectTasks = [...registered.values()].flatMap(project => {
      const task = operations.task(project);
      return task ? [{ ...task, name: project.name, projectId: project.id }] : [];
    });
    const active = [...generated.active, ...projectTasks, ...projectRows(database.tasks())].sort((a, b) =>
      a.startedAt.localeCompare(b.startedAt)
    );
    const stored = sources.slice(0, 2).flatMap(source => (source.status === 'fulfilled' ? [source.value] : []));
    const scheduled = sources[2].status === 'fulfilled' ? sources[2].value : undefined;
    const history = [
      ...generated.recent,
      ...projectRows(stored.flatMap(source => source.entries)),
      ...(scheduled?.history ?? [])
    ]
      .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))
      .slice(0, limit);
    return {
      active,
      history,
      scheduled: scheduled?.scheduled ?? [],
      scheduleUnavailable: !scheduled || scheduled.unavailable,
      limited: stored.some(source => source.limited),
      historyUnavailable: stored.length !== 2 || !scheduled
    };
  }

  const list = async res => send(res, 200, await snapshot());

  /**
   * @param {import('node:http').ServerResponse} res
   * @param {{ id?: unknown }} payload
   */
  async function cancel(res, { id }) {
    if (typeof id !== 'string' || !taskId.test(id)) return send(res, 400, { error: 'Choose a task to cancel.' });
    try {
      if (
        (await jobs.cancelTask(id)) ||
        database.cancelTask(id) ||
        projects().some(project => operations.cancelTask(project, id))
      ) {
        return send(res, 202, { cancelling: true });
      }
      if (await scheduledChecks.cancel(id)) return send(res, 202, { cancelled: true });
    } catch {
      return send(res, 409, { error: 'Could not confirm cancellation. Refresh Tasks to check its status.' });
    }
    return send(res, 409, { error: 'This task is no longer cancellable. Refresh Tasks to check its status.' });
  }

  async function schedule(res, payload) {
    try {
      return send(res, payload.mode === 'preview' ? 200 : 201, await scheduledChecks.schedule(payload));
    } catch (error) {
      return send(res, 409, { error: error.message.split('\n')[0] });
    }
  }

  return { list, cancel, schedule, snapshot };
}
