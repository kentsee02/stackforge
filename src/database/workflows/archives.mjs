export function createArchiveWorkflows({
  projectDatabase,
  projectConfig,
  databaseLog,
  resources,
  bindings,
  trackTransfer
}) {
  const { resourceBinding, verifyRestoreTarget } = bindings;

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
        let result;
        if (action === 'backup') {
          result = await resources.backup(project, binding, ports, signal, await temporaryFile(), recovery);
        } else {
          const verify = target => verifyRestoreTarget(project, target, binding);
          const prepared =
            action === 'preview' &&
            (await resources.preparePreview(project, binding, ports, signal, verify, recovery));
          const file = await receiveBackup(binding?.instance.engine ?? project.database);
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

  function startLegacyBackup(project, controller) {
    const record = databaseLog.begin(project, 'database-backup');
    const done = projectDatabase
      .databaseBackup(project, projectConfig.ports(project), undefined, controller.signal)
      .then(
        async result => {
          await record('succeeded');
          return result;
        },
        async error => {
          await record(error.name === 'AbortError' || controller.signal.aborted ? 'cancelled' : 'failed');
          throw error;
        }
      );
    return trackTransfer(project, controller, done, 'database-backup');
  }

  return { startArchive, startLegacyBackup };
}
