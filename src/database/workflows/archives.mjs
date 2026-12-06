// @ts-check
/**
 * @param {{
 *   projectDatabase: any,
 *   projectConfig: any,
 *   databaseLog: any,
 *   resources: any,
 *   bindings: any,
 *   trackTransfer: (project: import('../../contracts/project-record.mjs').ProjectRecord, controller: AbortController, done: Promise<any>, action?: string) => any
 * }} options
 */
export function createArchiveWorkflows({
  projectDatabase,
  projectConfig,
  databaseLog,
  resources,
  bindings,
  trackTransfer
}) {
  const { resourceBinding, verifyRestoreTarget } = bindings;

  /**
   * @param {import('../../contracts/project-record.mjs').ProjectRecord} project
   * @param {string} action
   * @param {AbortController} controller
   * @param {{ bindingId?: string, temporaryFile?: () => Promise<string>, receiveBackup?: (engine: string) => Promise<string>, approval?: unknown, confirmedTarget?: unknown, recovery?: unknown }} params
   */
  function startArchive(
    project,
    action,
    controller,
    { bindingId, temporaryFile, receiveBackup, approval, confirmedTarget, recovery }
  ) {
    const { signal } = controller;
    const done = (async () => {
      const binding = bindingId ? await resourceBinding(project, bindingId) : undefined;
      const ports = projectConfig.ports(project);
      const record =
        action === 'preview' ? undefined : databaseLog.begin(project, 'database-' + action, binding?.instanceId);
      try {
        /** @type {unknown} */
        let result;
        if (action === 'backup') {
          result = await resources.backup(project, binding, ports, signal, await temporaryFile?.(), recovery);
        } else {
          /** @param {unknown} target */
          const verify = target => verifyRestoreTarget(project, target, binding);
          const prepared =
            action === 'preview' &&
            (await resources.preparePreview(project, binding, ports, signal, verify, recovery));
          const file = await receiveBackup?.(binding?.instance.engine ?? project.database);
          if (action === 'preview')
            result = await resources.preview(project, binding, ports, file, signal, verify, prepared);
          else
            result = await resources.restore(
              project,
              binding,
              ports,
              file,
              approval,
              confirmedTarget,
              signal,
              verify,
              recovery
            );
        }
        await record?.('succeeded');
        return result;
      } catch (error) {
        await record?.(signal.aborted ? 'cancelled' : 'failed');
        throw error;
      }
    })();
    return trackTransfer(project, controller, done, action === 'preview' ? undefined : 'database-' + action);
  }

  /** @param {import('../../contracts/project-record.mjs').ProjectRecord} project @param {AbortController} controller */
  function startLegacyBackup(project, controller) {
    const record = databaseLog.begin(project, 'database-backup');
    const done = projectDatabase
      .databaseBackup(project, projectConfig.ports(project), undefined, controller.signal)
      .then(
        /** @param {unknown} result */
        async result => {
          await record('succeeded');
          return result;
        },
        /** @param {unknown} error */
        async error => {
          await record(
            (error instanceof Error && error.name === 'AbortError') || controller.signal.aborted
              ? 'cancelled'
              : 'failed'
          );
          throw error;
        }
      );
    return trackTransfer(project, controller, done, 'database-backup');
  }

  return { startArchive, startLegacyBackup };
}
