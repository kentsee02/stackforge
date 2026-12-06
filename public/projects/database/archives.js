import { writeResponse } from '/api.js';
import { setText, showMessage } from '/i18n.js';
import { createLazyDialog, databaseRestoreDialogMarkup } from '/projects/dialogs.js';
import { nativeSql, remoteSql } from './resources.js';

export function createDatabaseArchiveControls({
  $,
  state,
  selectedId,
  selectedProject,
  discoveredEngines,
  renderPage,
  refresh,
  refreshDevelopment,
  onRestored
}) {
  let restoring;
  let transferMessage;

  const encoded = value => btoa(String.fromCharCode(...new TextEncoder().encode(value)));
  const sqlRecovery = binding =>
    nativeSql(binding) || remoteSql(binding)
      ? {
          directory: nativeSql(binding) ? $('database-native-sql-directory').value.trim() : undefined,
          terms: $('database-native-sql-terms').checked
        }
      : undefined;

  async function archiveRequest(project, action, binding, file, approval, recovery) {
    const path = action === 'backup' ? '' : '/' + action;
    return writeResponse(`/api/projects/${project.id}/database-archive${path}`, {
      timeout: 660_000,
      headers: {
        'Content-Type': file ? 'application/octet-stream' : 'application/json',
        ...(binding && { 'X-StackForge-Binding': binding.id }),
        ...(approval && { 'X-StackForge-Preview': approval.id, 'X-StackForge-Target': encoded(approval.name) }),
        ...(recovery && {
          ...(recovery.directory && { 'X-StackForge-Recovery-Directory': encoded(recovery.directory) }),
          'X-StackForge-SQL-Server-Terms': recovery.terms ? 'accepted' : 'declined',
          ...(recovery.catalog && { 'X-StackForge-Recovery-Catalog': recovery.catalog })
        })
      },
      body: file ?? '{}'
    });
  }

  async function backupAction(binding) {
    const project = selectedProject();
    if (!project || state.pending) return;
    const recovery = sqlRecovery(binding);
    state.pending = { id: project.id, action: 'database-backup' };
    const message = value => {
      if (binding?.development && selectedId() === project.id)
        showMessage($('development-postgres-transfer-message'), value);
      else if (binding && !binding.compose && selectedId() === project.id)
        showMessage($('database-resource-message'), value);
      else transferMessage = { id: project.id, message: value };
    };
    message('Preparing backup…');
    renderPage();
    try {
      const response = await archiveRequest(project, 'backup', binding, undefined, undefined, recovery);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download =
        /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition'))?.[1] ?? 'database-backup.sfdb';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      message('Backup download started.');
    } catch (error) {
      message(error.message);
    } finally {
      state.pending = undefined;
      renderPage();
      refresh();
    }
  }

  const restoreDialog = createLazyDialog('database-restore-dialog', databaseRestoreDialogMarkup, dialog => {
    dialog.addEventListener('cancel', event => {
      if (state.pending?.action === 'database-restore') event.preventDefault();
    });
    function validRestore() {
      const file = $('database-restore-file').files[0];
      const catalog = $('database-recovery-catalog').value;
      const limit =
        restoring?.recovery ||
        (restoring?.binding?.development && ['sqlserver', 'mongodb', 'redis'].includes(restoring.binding.engine))
          ? 64
          : 512;
      return (
        file?.size > 0 &&
        file.size <= limit * 1024 * 1024 + 4096 &&
        !state.pending &&
        (!restoring?.recovery || /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,62}$/.test(catalog)) &&
        (!restoring?.approval || $('database-restore-name').value === restoring.approval.name)
      );
    }
    function resetRestorePreview() {
      if (!restoring) return;
      restoring.approval = undefined;
      $('database-restore-name').required = false;
      $('database-restore-confirm-field').hidden = true;
      showMessage($('database-restore-preview'), '');
      setText($('database-restore-submit'), 'Preview restore');
      $('database-restore-submit').disabled = !validRestore();
    }
    $('database-restore-file').addEventListener('change', resetRestorePreview);
    $('database-recovery-catalog').addEventListener('input', resetRestorePreview);
    $('database-restore-form').addEventListener('input', () => {
      $('database-restore-submit').disabled = !validRestore();
    });
    $('database-restore-form').addEventListener('submit', async event => {
      event.preventDefault();
      if (!restoring || !validRestore()) return;
      const { project, binding, approval, recovery } = restoring;
      const file = $('database-restore-file').files[0];
      state.pending = { id: project.id, action: 'database-restore' };
      $('database-restore-submit').disabled = true;
      $('database-restore-file').disabled = true;
      $('database-recovery-catalog').disabled = true;
      $('database-restore-cancel').disabled = true;
      showMessage(
        $('database-restore-preview'),
        approval ? 'Restoring database…' : 'Verifying backup in isolation…'
      );
      renderPage();
      try {
        const response = await archiveRequest(
          project,
          approval ? 'restore' : 'preview',
          binding,
          file,
          approval,
          recovery && { ...recovery, catalog: $('database-recovery-catalog').value }
        );
        const result = await response.json();
        if (approval) {
          dialog.close();
          if (binding?.development && selectedId() === project.id)
            showMessage($('development-postgres-transfer-message'), 'Database restored and verified.');
          else if (binding && !binding.compose)
            showMessage($('database-resource-message'), 'Database restored and verified.');
          else transferMessage = { id: project.id, message: 'Database restored and verified.' };
          if (binding) onRestored();
        } else {
          restoring.approval = result;
          showMessage($('database-restore-preview'), [
            result.recovery ? `${result.recovery.host}:${result.recovery.port} / ${result.name}` : result.name,
            result.recovery?.dataDirectory,
            result.recovery?.logDirectory === result.recovery?.dataDirectory ? '' : result.recovery?.logDirectory,
            `${discoveredEngines[result.metadata.engine]} ${result.metadata.version}`,
            result.metadata.engine === 'redis'
              ? `${result.objects} keys verified in isolation`
              : `${result.objects}${result.limited ? '+' : ''} objects verified in isolation`,
            result.metadata.legacy ? 'Checksum calculated for this older backup' : '',
            `SHA-256 ${result.metadata.checksum}`
          ]);
          $('database-restore-expected').textContent = result.name;
          $('database-restore-name').value = '';
          $('database-restore-name').required = true;
          $('database-restore-confirm-field').hidden = false;
          setText($('database-restore-submit'), 'Restore backup');
          $('database-restore-name').focus();
        }
      } catch (error) {
        showMessage($('database-restore-preview'), error.message);
      } finally {
        state.pending = undefined;
        $('database-restore-file').disabled = false;
        $('database-recovery-catalog').disabled = false;
        $('database-restore-cancel').disabled = false;
        $('database-restore-submit').disabled = !validRestore();
        renderPage();
        refresh();
        if (binding?.development) void refreshDevelopment();
      }
    });
    $('database-restore-cancel').addEventListener('click', () => dialog.close());
  });

  function openRestore(binding) {
    const project = selectedProject();
    if (!project || state.pending) return;
    const dialog = restoreDialog.ensure();
    const recovery = sqlRecovery(binding);
    restoring = { project, binding, recovery };
    $('database-restore-form').reset();
    const requirements = recovery
      ? 'Choose a SQL Server StackForge backup up to 64 MiB and a new database name.'
      : binding?.development &&
        {
          sqlserver:
            'Choose a SQL Server StackForge backup up to 64 MiB. Restore requires an empty project-owned database.',
          mongodb:
            'Choose a MongoDB StackForge backup up to 64 MiB. Restore requires an empty project-owned database.',
          redis: 'Choose a Redis StackForge backup up to 64 MiB. Restore requires an empty project-owned instance.'
        }[binding.engine];
    $('database-restore-file').accept = requirements ? '.sfdb' : '.sfdb,.dump,.sql';
    $('database-recovery-catalog-field').hidden = !recovery;
    $('database-recovery-catalog').required = Boolean(recovery);
    $('database-recovery-catalog').disabled = false;
    $('database-dedicated-restore-requirements').hidden = !requirements;
    if (requirements) setText($('database-dedicated-restore-requirements'), requirements);
    $('database-restore-name').required = false;
    $('database-restore-confirm-field').hidden = true;
    showMessage($('database-restore-preview'), '');
    setText($('database-restore-submit'), 'Preview restore');
    $('database-restore-submit').disabled = true;
    dialog.showModal();
  }

  return {
    backup: backupAction,
    restore: openRestore,
    message: id => (transferMessage?.id === id ? transferMessage.message : undefined),
    clearMessage() {
      transferMessage = undefined;
    }
  };
}
