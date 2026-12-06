import { setText, showMessage } from '/i18n.js';
import { createLazyDialog, databaseConnectionDialogMarkup } from '/projects/dialogs.js';

export function createDatabaseConnectionControls({
  $,
  post,
  state,
  renderPage,
  currentDiscovery,
  loadDatabaseDiscovery,
  discoveredEngines
}) {
  let configuringDatabase;

  const connectionDialog = createLazyDialog(
    'database-connection-dialog',
    databaseConnectionDialogMarkup,
    dialog => {
      $('database-connection-cancel').addEventListener('click', () => dialog.close());
      dialog.addEventListener('cancel', event => {
        if (state.pending?.action === 'database-connection-config') event.preventDefault();
      });
      dialog.addEventListener('close', () => {
        $('database-connection-form').reset();
        configuringDatabase = undefined;
      });
      $('database-connection-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (!configuringDatabase || state.pending) return;
        const { projectId, requirement } = configuringDatabase;
        const url = $('database-connection-url');
        state.pending = { id: projectId, action: 'database-connection-config' };
        for (const id of ['database-connection-save', 'database-connection-cancel', 'database-connection-url'])
          $(id).disabled = true;
        showMessage($('database-connection-message'), 'Saving database connection…');
        renderPage();
        try {
          await post(
            `/api/projects/${projectId}/database-connection-config`,
            {
              requirementId: requirement.id,
              value: url.value,
              revision: requirement.environmentEdit?.revision
            },
            30_000
          );
          dialog.close();
          if (currentDiscovery()?.id === projectId) await loadDatabaseDiscovery(requirement.id);
        } catch (error) {
          showMessage($('database-connection-message'), error.message);
        } finally {
          url.value = '';
          for (const id of ['database-connection-save', 'database-connection-cancel', 'database-connection-url'])
            $(id).disabled = false;
          if (dialog.open) url.focus();
          state.pending = undefined;
          renderPage();
        }
      });
    }
  );

  function resetInitialization() {
    $('database-initialize-form').reset();
    $('database-initialization-plan').hidden = true;
    $('database-initialize-submit').disabled = true;
    const view = currentDiscovery();
    if (view) view.plan = undefined;
  }

  function openDatabaseConnection(projectId, requirement) {
    const view = currentDiscovery();
    if (state.pending || view?.id !== projectId || view.working) return;
    const dialog = connectionDialog.ensure();
    configuringDatabase = { projectId, requirement };
    const name = requirement.environmentEdit?.file ?? '.env';
    const file = requirement.directory === '.' ? name : `${requirement.directory}/${name}`;
    setText(
      $('database-connection-title'),
      requirement.environmentEdit ? 'Edit database connection' : 'Configure database connection'
    );
    setText($('database-connection-target'), `Save ${requirement.environmentVariable} in ${file}`);
    $('database-connection-form').reset();
    showMessage($('database-connection-message'), '');
    dialog.showModal();
  }

  async function localDatabaseAction(action) {
    const view = currentDiscovery();
    if (!view || view.working || state.pending) return;
    const binding = view.bindings?.find(item => item.id === $('database-binding').value);
    if (!binding) return;
    view.working = true;
    renderPage();
    try {
      const data = { bindingId: binding.id };
      if (action !== 'database-local-check')
        Object.assign(data, {
          user: $('database-local-user').value,
          password: $('database-local-password').value,
          schema: $('database-local-schema').checked
        });
      if (action === 'database-initialize') {
        if (!view.plan || $('database-initialize-name').value !== view.plan.name) return;
        Object.assign(data, { planId: view.plan.id, confirmName: view.plan.name });
      }
      const result = await post(`/api/projects/${view.id}/${action}`, data, 120000);
      if (view !== currentDiscovery()) return;
      if (result.installation) {
        const { kind, clientVersion, serverVersion, serviceStatus, portOpen, help } = result.installation;
        const docker = kind === 'project-docker';
        const native = kind === 'project-native';
        showMessage($('database-local-status'), [
          clientVersion
            ? docker
              ? `Container client version ${clientVersion}`
              : `Client version ${clientVersion}`
            : docker
              ? ''
              : 'Database client unavailable',
          serverVersion ? `Server version ${serverVersion}` : '',
          docker
            ? serviceStatus === 'running'
              ? 'Project PostgreSQL container running'
              : 'Project PostgreSQL container stopped'
            : native
              ? {
                  running: 'Project native database running',
                  stopped: 'Project native database stopped',
                  unknown: 'Project native database identity unverified'
                }[serviceStatus]
              : {
                  running: 'Local service running',
                  stopped: 'Local service stopped',
                  unknown: 'Local service status unknown'
                }[serviceStatus],
          portOpen ? 'Port reachable' : 'Port unavailable'
        ]);
        if (help) $('database-local-help').href = help;
        $('database-local-help').hidden = !help || Boolean(clientVersion && portOpen);
      } else if (action === 'database-initialization-plan') {
        resetInitialization();
        view.plan = { id: result.id, name: binding.instance.name };
        $('database-initialize-expected').textContent = binding.instance.name;
        showMessage($('database-initialization-summary'), [
          result.verified
            ? `${discoveredEngines[binding.instance.engine]} ${result.version}`
            : 'Database server identity is unverified',
          result.exists
            ? result.empty
              ? 'Existing empty database'
              : 'Existing database with objects'
            : 'Database is missing',
          ...result.steps.map(step => (step === 'create' ? 'Create database' : 'Initialize empty schema'))
        ]);
        $('database-migration-preview').replaceChildren(
          ...result.migrations.map(item => {
            const row = document.createElement('li');
            row.textContent = `${item.file} · ${item.table} (${item.columns.join(', ')})`;
            return row;
          })
        );
        $('database-initialization-plan').hidden = false;
        $('database-initialize-form').hidden = !result.steps.length || binding.shared;
      } else {
        resetInitialization();
        $('database-local-password').value = '';
        showMessage(
          $('database-initialization-message'),
          result.schema === 'verified' ? 'Database schema verified.' : 'Database connection verified.'
        );
      }
    } catch (error) {
      if (view === currentDiscovery()) showMessage($('database-initialization-message'), error.message);
    } finally {
      view.working = false;
      if (view === currentDiscovery()) renderPage();
    }
  }

  $('database-local-check').addEventListener('click', () => localDatabaseAction('database-local-check'));
  $('database-local-form').addEventListener('input', resetInitialization);
  $('database-local-form').addEventListener('submit', event => {
    event.preventDefault();
    showMessage($('database-initialization-message'), '');
    void localDatabaseAction('database-initialization-plan');
  });
  $('database-initialize-name').addEventListener('input', renderPage);
  $('database-initialize-form').addEventListener('submit', event => {
    event.preventDefault();
    void localDatabaseAction('database-initialize');
  });

  return { open: openDatabaseConnection, resetInitialization };
}
