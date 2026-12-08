import { errorMessage } from '/api.js';
import { setText, showMessage } from '/i18n.js';

export const nativeSql = binding => binding?.nativeSqlServerRecovery;
export const remoteSql = binding =>
  binding?.instance?.provider === 'remote' && binding.instance.engine === 'sqlserver';

export function createDatabaseResourceControls({ $, post, state, renderPage, currentDiscovery, archives }) {
  const resourceBinding = () =>
    currentDiscovery()?.bindings?.find(item => item.id === $('database-resource').value);

  function render(locked) {
    const binding = resourceBinding();
    const sqlite = binding?.instance.provider === 'sqlite';
    const remote = binding?.instance.provider === 'remote';
    const local = binding?.instance.provider === 'local';
    const status = currentDiscovery().resourceStatus;
    const can = status?.capabilities ?? {};
    const native = nativeSql(binding);
    const sqlRemote = remoteSql(binding);
    const recoveryReady =
      !(native || sqlRemote) || ((sqlRemote || status?.nativeSqlServer) && $('database-native-sql-terms').checked);
    $('database-native-sql-server').hidden = !(native || sqlRemote);
    $('database-native-sql-location').hidden = !native;
    $('database-remote-sql-storage').hidden = !sqlRemote;
    $('database-remote-sql-storage').disabled = !sqlRemote || locked;
    $('database-remote-ca').required = !sqlRemote;
    setText(
      $('database-remote-ca-label'),
      sqlRemote ? 'Object store CA certificate path (optional)' : 'Absolute path to the trusted CA certificate'
    );
    $('database-native-sql-directory').disabled = locked;
    $('database-native-sql-terms').disabled = locked;
    $('database-remote-form').hidden = !remote;
    $('database-remote-form').querySelector('button[type=submit]').disabled = locked;
    $('database-remote-test').disabled = locked || !binding?.profileSaved;
    $('database-remote-remove').disabled = locked || !binding?.profileSaved;
    $('database-sqlite-inspect').hidden = !sqlite;
    $('database-sqlite-inspect').disabled = locked;
    $('database-local-transfer').hidden = !local;
    $('database-local-transfer').disabled = locked;
    $('database-sqlite-create').hidden = !sqlite || !can.create;
    $('database-sqlite-create').disabled = locked;
    $('database-resource-backup').disabled = locked || !recoveryReady || !can.backup;
    $('database-resource-restore').disabled =
      locked || !recoveryReady || (!(native || sqlRemote) && binding?.shared) || !can.restore;
    $('database-sqlite-confirm-submit').disabled =
      locked || $('database-sqlite-path').value !== binding?.instance.path;
  }

  function resetResource() {
    clearStatus();
    $('database-native-sql-directory').value = '';
    $('database-native-sql-terms').checked = false;
    $('database-remote-form').reset();
    $('database-sqlite-confirm').reset();
    $('database-sqlite-confirm').hidden = true;
    $('database-resource-objects').replaceChildren();
    showMessage($('database-resource-message'), '');
  }

  async function resourceAction(action, mode) {
    const view = currentDiscovery();
    const binding = resourceBinding();
    if (!binding || state.pending || view.working) return;
    view.working = true;
    renderPage();
    const payload = { bindingId: binding.id };
    if (action === 'database-local-status' && nativeSql(binding))
      payload.directory = $('database-native-sql-directory').value.trim();
    if (mode) payload.mode = mode;
    if (mode === 'save')
      Object.assign(payload, {
        user: $('database-remote-user').value,
        password: $('database-remote-password').value,
        ca: $('database-remote-ca').value.trim()
      });
    if (mode === 'save' && remoteSql(binding)) {
      const value = suffix => $('database-remote-sql-' + suffix).value.trim();
      payload.storage = {
        endpoint: value('endpoint'),
        bucket: value('bucket'),
        prefix: value('prefix'),
        region: value('region'),
        accessKey: value('access-key'),
        secretKey: value('secret-key')
      };
    }
    if (action === 'database-sqlite-create') payload.confirmPath = $('database-sqlite-path').value;
    const current = () => view === currentDiscovery() && binding.id === resourceBinding()?.id;
    try {
      let result = await post(
        `/api/projects/${view.id}/${action}`,
        payload,
        action === 'database-remote-profile' || payload.directory ? 70000 : 45000
      );
      if (action === 'database-sqlite-create')
        result = await post(`/api/projects/${view.id}/database-sqlite-inspect`, { bindingId: binding.id }, 45000);
      if (!current()) return;
      view.resourceStatus = result;
      if (typeof result.saved === 'boolean') binding.profileSaved = result.saved;
      $('database-sqlite-confirm').hidden = true;
      $('database-resource-objects').replaceChildren(
        ...(result.details?.objects ?? []).map(item => {
          const row = document.createElement('li');
          row.textContent = `${item.type} · ${item.name}`;
          return row;
        })
      );
      if (action === 'database-local-status' || (action === 'database-remote-profile' && mode !== 'remove')) {
        showMessage($('database-resource-message'), [
          action === 'database-local-status' ? 'Local connection verified' : 'Remote connection verified',
          result.version,
          result.capabilities.backup ? 'Backup allowed' : 'Backup unavailable',
          result.capabilities.restore ? 'Restore allowed' : 'Restore unavailable',
          result.restoreHint,
          action === 'database-remote-profile' && 'Provider management unavailable'
        ]);
      } else
        showMessage(
          $('database-resource-message'),
          mode === 'remove'
            ? 'Remote connection profile removed.'
            : result.exists
              ? 'SQLite schema inspected.'
              : 'The SQLite file is missing.'
        );
    } catch (error) {
      if (current()) {
        view.resourceStatus = undefined;
        showMessage($('database-resource-message'), errorMessage(error));
      }
    } finally {
      if (current()) {
        $('database-remote-password').value = '';
        $('database-remote-sql-secret-key').value = '';
        $('database-remote-sql-access-key').value = '';
      }
      view.working = false;
      if (view === currentDiscovery()) renderPage();
    }
  }

  function clearStatus() {
    const view = currentDiscovery();
    if (view) view.resourceStatus = undefined;
  }

  $('database-resource').addEventListener('change', () => {
    resetResource();
    renderPage();
  });
  $('database-remote-form').addEventListener('submit', event => {
    event.preventDefault();
    void resourceAction('database-remote-profile', 'save');
  });
  $('database-remote-test').addEventListener('click', () => resourceAction('database-remote-profile', 'test'));
  $('database-remote-remove').addEventListener('click', () => resourceAction('database-remote-profile', 'remove'));
  $('database-sqlite-inspect').addEventListener('click', () => resourceAction('database-sqlite-inspect'));
  $('database-local-transfer').addEventListener('click', () => resourceAction('database-local-status'));
  $('database-native-sql-directory').addEventListener('input', () => {
    clearStatus();
    showMessage($('database-resource-message'), '');
    renderPage();
  });
  $('database-native-sql-terms').addEventListener('change', renderPage);
  $('database-sqlite-create').addEventListener('click', () => {
    const binding = resourceBinding();
    if (!binding || state.pending) return;
    $('database-sqlite-expected').textContent = binding.instance.path;
    $('database-sqlite-confirm').hidden = false;
    $('database-sqlite-path').focus();
  });
  $('database-sqlite-path').addEventListener('input', renderPage);
  $('database-sqlite-confirm').addEventListener('submit', event => {
    event.preventDefault();
    void resourceAction('database-sqlite-create');
  });
  $('database-resource-backup').addEventListener('click', () => archives.backup(resourceBinding()));
  $('database-resource-restore').addEventListener('click', () => archives.restore(resourceBinding()));

  return { render, reset: resetResource, clearStatus };
}
