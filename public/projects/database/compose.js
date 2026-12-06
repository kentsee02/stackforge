import { showMessage } from '/i18n.js';
import { createLazyDialog, databaseDeleteDialogMarkup } from '/projects/dialogs.js';

export function createComposeDatabaseControls({
  $,
  request,
  renderOutput,
  stackNames,
  diagnosticMessages,
  state,
  selectedId,
  renderPage,
  act,
  archives
}) {
  let databaseView;
  let deletingDatabase;

  const databaseLabels = {
    absent: 'Database not created',
    stopped: 'Stopped',
    running: 'Running',
    starting: 'Starting…',
    stopping: 'Stopping…',
    restarting: 'Restarting…',
    unhealthy: 'Health check failed',
    paused: 'Paused'
  };

  function renderDatabase(project, busy, unavailable) {
    const details = $('project-database');
    details.hidden = !project.hasComposeDatabase;
    if (databaseView?.id !== project.id) databaseView = { id: project.id, next: 0 };
    const view = databaseView;
    $('database-compose-target').hidden = (view.services?.length ?? 0) < 2;
    $('database-compose-service').disabled =
      unavailable || view.loading || Boolean(state.pending) || project.operation === 'databaseTask';
    const task = project.databaseTask;
    if (view.taskStatus !== task?.status) view.next = 0;
    view.taskStatus = task?.status;
    const changing = project.operation === 'databaseTask';
    const status =
      changing && task?.phase !== 'database-delete'
        ? task?.phase === 'database-stop'
          ? 'stopping'
          : 'starting'
        : view.status;
    $('database-engine').textContent = stackNames[view.engine ?? project.database] ?? '';
    showMessage(
      $('database-status'),
      databaseLabels[status] ?? (view.error ? 'Database status unavailable' : 'Checking database…')
    );
    const transitioning = project.unmanaged
      ? ['starting', 'stopping'].includes(project.status)
      : busy && !project.initialized;
    const disabled = unavailable || transitioning || !view.status || Boolean(view.error);
    const can = view.capabilities ?? {};
    $('database-start').disabled = disabled || !can.start;
    $('database-stop').disabled = disabled || !can.stop;
    $('database-logs').disabled = view.loading || Boolean(view.error) || !can.logs;
    $('database-backup').disabled = unavailable || Boolean(view.error) || !can.backup;
    $('database-restore').disabled = unavailable || busy || Boolean(view.error) || !can.restore;
    const deleteVolume = $('database-delete');
    deleteVolume.hidden = project.unmanaged || !project.hasComposeDatabase;
    deleteVolume.disabled = disabled || busy || !can.delete;
    const transfer =
      archives.message(project.id) ??
      (task?.phase === 'database-delete' && task.status === 'succeeded' ? 'Database data volume deleted.' : '');
    showMessage($('database-transfer-message'), transfer);
    $('database-transfer-message').hidden = !transfer;
    const issue = task?.diagnostic ?? view.diagnostic;
    const hint =
      issue === 'docker'
        ? 'Start Docker Desktop or the Docker Engine to manage the database.'
        : diagnosticMessages[issue];
    const error =
      state.actionError?.id === project.id && state.actionError.action?.startsWith('database-')
        ? state.actionError.message
        : (hint ?? task?.error ?? view.error ?? view.startHint ?? view.restoreHint ?? view.deleteHint);
    showMessage($('database-error'), error);
    $('database-error').hidden = !error;
    $('database-transition').hidden = !transitioning || Boolean(error);
    $('database-output').hidden = !task?.log || task.status === 'succeeded';
    renderOutput($('database-output'), project.id, task?.log);
    $('database-log-empty').hidden = view.log !== '';
    $('database-container-log').hidden = !view.log;
    renderOutput($('database-container-log'), project.id, view.log);
  }

  async function loadDatabase(logs = false) {
    const view = databaseView;
    if (
      !view ||
      view.loading ||
      (!logs && Date.now() < view.next) ||
      !$('project-database').open ||
      $('project-database').hidden
    )
      return;
    view.loading = true;
    $('database-logs').disabled = true;
    $('database-compose-service').disabled = true;
    try {
      // Allow time for the Compose list, inspection, and optional log commands.
      const params = new URLSearchParams({ capabilities: '1' });
      if (logs) params.set('logs', '1');
      if (view.binding) params.set('binding', view.binding);
      const result = await request(`/api/projects/${view.id}/database?${params}`, {
        signal: AbortSignal.timeout(50_000)
      });
      Object.assign(
        view,
        {
          startHint: undefined,
          restoreHint: undefined,
          deleteHint: undefined,
          error: undefined,
          diagnostic: undefined
        },
        result
      );
      if (view === databaseView && result.services?.length > 1) {
        const select = $('database-compose-service');
        select.replaceChildren(
          ...result.services.map(
            service => new Option(`${service.name} · ${stackNames[service.engine]}`, service.id)
          )
        );
        select.value = view.binding;
      }
      if (logs && result.log === undefined) view.log = '';
      if (!logs && result.status === 'absent') view.log = undefined;
    } catch (error) {
      Object.assign(view, { error: error.message, diagnostic: error.diagnostic });
    } finally {
      view.loading = false;
      view.next = Date.now() + 3500;
      if (view === databaseView) {
        renderPage();
        if (view.requestedBinding) openExisting(view.requestedBinding);
      }
    }
  }

  function composeBinding() {
    return databaseView?.id === selectedId() && databaseView?.services?.length > 1
      ? { id: databaseView.binding, compose: true }
      : undefined;
  }
  $('database-compose-service').addEventListener('change', event => {
    Object.assign(databaseView, { binding: event.target.value, next: 0, status: undefined, log: undefined });
    archives.clearMessage();
    renderPage();
    void loadDatabase();
  });
  $('database-start').addEventListener('click', () =>
    act(selectedId(), 'database-start', { bindingId: composeBinding()?.id })
  );
  $('database-stop').addEventListener('click', () =>
    act(selectedId(), 'database-stop', { bindingId: composeBinding()?.id })
  );
  $('database-logs').addEventListener('click', () => loadDatabase(true));
  $('database-backup').addEventListener('click', () => archives.backup(composeBinding()));
  $('project-database').addEventListener('toggle', () => loadDatabase());
  $('database-restore').addEventListener('click', () => archives.restore(composeBinding()));

  const deleteDialog = createLazyDialog('database-delete-dialog', databaseDeleteDialogMarkup, dialog => {
    $('database-delete-name').addEventListener('input', event => {
      const input = event.target instanceof HTMLInputElement ? event.target : undefined;
      $('database-delete-submit').disabled = input?.value !== deletingDatabase?.volume;
    });
    $('database-delete-cancel').addEventListener('click', () => dialog.close());
    $('database-delete-form').addEventListener('submit', event => {
      event.preventDefault();
      if (!deletingDatabase || state.pending || $('database-delete-name').value !== deletingDatabase.volume)
        return;
      dialog.close();
      act(deletingDatabase.id, 'database-delete', { confirmVolume: deletingDatabase.volume });
    });
  });

  $('database-delete').addEventListener('click', async () => {
    const id = selectedId();
    if (!id || state.pending) return;
    state.pending = { id, action: 'database-delete' };
    state.actionError = undefined;
    archives.clearMessage();
    renderPage();
    try {
      const { volume } = await request(`/api/projects/${id}/database-delete`, {
        signal: AbortSignal.timeout(90_000)
      });
      if (id !== selectedId()) return;
      deletingDatabase = { id, volume };
      const dialog = deleteDialog.ensure();
      $('database-delete-form').reset();
      $('database-delete-expected').textContent = volume;
      $('database-delete-submit').disabled = true;
      dialog.showModal();
    } catch (error) {
      state.actionError = { id, action: 'database-delete', message: error.message };
    } finally {
      state.pending = undefined;
      renderPage();
    }
  });

  function openExisting(id) {
    const panel = $('project-database');
    if (panel.hidden || !databaseView) return;
    panel.open = true;
    panel.querySelector('summary').focus();
    if (databaseView.loading) databaseView.requestedBinding = id;
    else {
      Object.assign(databaseView, {
        binding: id,
        requestedBinding: undefined,
        next: 0,
        status: undefined,
        log: undefined
      });
      void loadDatabase();
    }
  }

  return { render: renderDatabase, refresh: loadDatabase, openExisting };
}
