import { setText } from '/i18n.js';
import { cloudDatabaseDialogMarkup, createLazyDialog } from '/projects/dialogs.js';

const statuses = {
  unconfigured: 'Connect a Neon organization to create a dedicated PostgreSQL database.',
  configured: 'Select a detected PostgreSQL service and a Neon region.',
  'no-service': 'No eligible PostgreSQL service was detected for this project.',
  'creation-unverified': 'Neon did not confirm creation. Refresh to check for the original project.',
  provisioning: 'Neon is provisioning the database. Refresh to verify its resources.',
  deleting: 'Neon is deleting the project. Refresh to confirm removal.',
  active: 'The registered Neon compute is active.',
  idle: 'The registered Neon compute is suspended.',
  changing: 'Neon is updating the registered compute. Refresh its status shortly.',
  unknown: 'Neon did not report a supported compute state.',
  init: 'Neon is initializing the registered compute.',
  disabled: 'The registered Neon compute is disabled.'
};

export function createCloudDatabase({ $, request, post, state, renderPage, reloadDiscovery }) {
  const el = name => $('cloud-database-' + name);
  const panel = $('project-cloud-database');
  let view, review;

  function renderApproval() {
    const creating = review?.mode === 'create';
    el('apply').disabled =
      !review ||
      view?.working ||
      view?.locked ||
      el('confirm').value !== el('confirm-target').textContent ||
      (creating && !el('usage').checked);
  }

  function renderControls() {
    if (!view) return;
    const { info, working, locked, error, message } = view;
    const problem = error ?? info?.problem;
    const disabled = working || locked;
    const status =
      info?.status === 'configured' && !info.options?.length
        ? 'No eligible PostgreSQL service was detected for this project.'
        : statuses[info?.status];
    setText(
      el('status'),
      working ? 'Checking Neon…' : (problem ?? message ?? status ?? 'Refresh to check the Neon configuration.')
    );
    el('status').classList.toggle('project-operation-error', !working && Boolean(problem));
    el('organization').hidden = !info?.organization;
    el('target').hidden = !info?.target;
    if (info?.organization)
      setText(el('organization'), [info.organization.name, info.organization.id, info.organization.plan]);
    if (info?.target)
      setText(
        el('target'),
        [info.target.name, info.target.id, info.target.host, info.target.database].filter(Boolean)
      );
    el('disconnect').hidden = !info?.organization || Boolean(info.target);
    el('credentials').hidden = info?.status === 'no-service';
    el('create').hidden = info?.status !== 'configured' || !info.options?.length || !info.regions?.length;
    el('save').hidden = !info?.connections?.length;
    el('start').hidden = !info?.canStart;
    el('suspend').hidden = !info?.canSuspend;
    el('delete').hidden = !info?.canDelete;
    for (const name of [
      'connect',
      'disconnect',
      'org',
      'key',
      'service',
      'region',
      'name',
      'preview',
      'requirement',
      'save-button',
      'start',
      'suspend',
      'delete',
      'refresh'
    ]) {
      el(name).disabled = Boolean(disabled);
    }
    if (approvalDialog.open) renderApproval();
  }

  function options(name, choices, label, fallback, placeholder) {
    const select = el(name);
    const prev = select.value;
    const prompt = new Option('', '');
    if (placeholder) setText(prompt, placeholder);
    select.replaceChildren(
      ...(placeholder && choices.length > 1 ? [prompt] : []),
      ...choices.map(item => {
        const option = new Option('', item.id);
        setText(option, label(item));
        return option;
      })
    );
    if (choices.some(item => item.id === prev)) select.value = prev;
    else if (fallback) select.value = fallback;
  }

  function show(info) {
    view.info = info;
    if (info.organization && !el('org').value) el('org').value = info.organization.id;
    options(
      'service',
      info.options ?? [],
      item => (item.directory === '.' ? 'Project root' : item.directory),
      undefined,
      'Choose a database service'
    );
    options('region', info.regions ?? [], item => item.name, info.regions?.find(item => item.default)?.id);
    options('requirement', info.connections ?? [], item => [item.variable, item.file ?? item.source]);
  }

  async function load() {
    const current = view;
    if (!current || current.working || !panel.open) return;
    Object.assign(current, { working: true, error: undefined });
    renderControls();
    try {
      const info = await request('/api/projects/' + current.id + '/database-cloud', {
        signal: AbortSignal.timeout(60000)
      });
      if (view === current) show(info);
    } catch (error) {
      Object.assign(current, { error: error.message, info: undefined });
    } finally {
      current.working = false;
      if (view === current) renderControls();
    }
  }

  const approvalDialog = createLazyDialog('cloud-database-dialog', cloudDatabaseDialogMarkup, dialog => {
    el('cancel').addEventListener('click', () => dialog.close());
    el('confirm').addEventListener('input', renderApproval);
    el('usage').addEventListener('change', renderApproval);
    el('confirm-form').addEventListener('submit', event => {
      event.preventDefault();
      if (el('apply').disabled || !review) return;
      const { mode, result } = review;
      const payload = { plan: result.plan, confirm: el('confirm').value };
      if (mode === 'create')
        Object.assign(payload, {
          targetId: result.targetId,
          region: result.target.region,
          database: result.target.database,
          acceptUsage: el('usage').checked
        });
      dialog.close();
      void send(mode, payload);
    });
  });

  function openApproval(mode, result) {
    const dialog = approvalDialog.ensure();
    const creating = mode === 'create';
    const { target } = result;
    review = { mode, result };
    const label = creating ? 'Create Neon project' : 'Delete Neon project';
    setText(el('dialog-title'), label);
    setText(
      el('dialog-target'),
      creating
        ? [
            result.organization.name,
            result.organization.plan,
            result.location,
            'PostgreSQL ' + result.pgVersion,
            target.directory === '.' ? 'Project root' : target.directory,
            target.name,
            ...(result.evidence ?? [])
          ]
        : [target.id, target.host, target.database].filter(Boolean)
    );
    setText(
      el('confirm-hint'),
      creating ? 'Type the target database name to confirm.' : 'Type the exact Neon project name to confirm.'
    );
    el('confirm-target').textContent = creating ? target.database : target.name;
    el('confirm').value = '';
    el('usage').checked = false;
    el('usage-label').hidden = !creating;
    el('delete-warning').hidden = creating;
    el('apply').className = creating ? 'primary' : 'secondary danger';
    el('apply').disabled = true;
    setText(el('apply'), label);
    dialog.showModal();
  }

  async function send(mode, payload = {}) {
    const current = view;
    if (!current || current.working || current.locked || state.pending) return;
    Object.assign(current, { working: true, error: undefined, message: undefined });
    state.pending = { id: current.id, action: 'database-cloud' };
    renderPage();
    try {
      const result = await post('/api/projects/' + current.id + '/database-cloud', { mode, ...payload }, 120000);
      if (view !== current) return;
      if (mode === 'preview') openApproval('create', result);
      if (mode === 'delete-preview') openApproval('delete', result);
      if (mode === 'authorize') el('credentials').open = false;
      if (mode === 'disconnect') el('org').value = '';
      if (mode === 'refresh' && current.info?.status === 'deleting' && result.changed) {
        current.message =
          'Neon confirmed deletion. Update any project connection settings that used this database.';
        void reloadDiscovery();
      }
      if (mode === 'save') {
        current.message = 'Connection settings saved. Continue with the project’s database setup.';
        void reloadDiscovery();
      }
    } catch (error) {
      current.error = error.message;
    } finally {
      current.working = false;
      state.pending = undefined;
      if (view === current && !['preview', 'delete-preview'].includes(mode)) {
        const problem = current.error;
        await load();
        if (problem) current.error = problem;
      }
      renderPage();
    }
  }

  panel.addEventListener('toggle', () => {
    if (panel.open) void load();
  });
  el('authorize').addEventListener('submit', event => {
    event.preventDefault();
    const key = el('key').value;
    el('key').value = '';
    void send('authorize', { organization: el('org').value, key });
  });
  for (const mode of ['disconnect', 'start', 'suspend']) el(mode).addEventListener('click', () => void send(mode));
  el('delete').addEventListener('click', () => void send('delete-preview'));
  el('refresh').addEventListener('click', () => {
    if (!view) return;
    view.message = undefined;
    if (['creation-unverified', 'provisioning', 'deleting'].includes(view.info?.status)) void send('refresh');
    else void load();
  });
  el('create').addEventListener('submit', event => {
    event.preventDefault();
    void send('preview', {
      targetId: el('service').value,
      region: el('region').value,
      database: el('name').value
    });
  });
  el('save').addEventListener('submit', event => {
    event.preventDefault();
    const item = view?.info?.connections?.find(choice => choice.id === el('requirement').value);
    if (item) void send('save', { requirementId: item.id, revision: item.revision });
  });

  return {
    render(project, locked) {
      panel.hidden = !project?.canDevelopPostgres || project.offline;
      if (view?.id !== project?.id || panel.hidden) {
        approvalDialog.close();
        review = undefined;
        view = undefined;
        el('credentials').open = false;
        el('org').value = '';
        el('key').value = '';
        el('name').value = project
          ? ('app_' + project.name.toLowerCase().replace(/[^a-z0-9_]+/g, '_')).slice(0, 48)
          : '';
        if (panel.hidden) panel.open = false;
        else view = { id: project.id, locked };
        if (view && panel.open) void load();
      }
      if (view) view.locked = locked;
      renderControls();
    }
  };
}
