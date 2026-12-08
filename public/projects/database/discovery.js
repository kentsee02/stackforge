import { errorMessage } from '/api.js';
import { setText, showMessage } from '/i18n.js';
import { createPostgresSetup } from '/projects/postgres-setup.js';
import { drizzlePreview } from '/projects/drizzle-preview.js';
import { alembicPreview } from '/projects/alembic-preview.js';
import { efCorePreview } from '/projects/ef-core-preview.js';
import { flywayPreview } from '/projects/flyway-preview.js';
import { liquibasePreview } from '/projects/liquibase-preview.js';
import { createDatabaseConnectionControls } from './connections.js';
import { createDatabaseResourceControls } from './resources.js';

const discoveryStates = {
  configured: 'Configured target',
  unverified: 'Unverified target',
  missing: 'Missing configuration or file',
  placeholder: 'Template or placeholder',
  ambiguous: 'Ambiguous configuration',
  declared: 'Declared dependency'
};

export function createDatabaseDiscoveryControls({
  $,
  request,
  post,
  state,
  renderPage,
  selectedId,
  selectedProject,
  discoveredEngines,
  openDevelopment,
  archives
}) {
  let databaseDiscovery;
  const currentDiscovery = () => databaseDiscovery;
  const connections = createDatabaseConnectionControls({
    $,
    post,
    state,
    renderPage,
    currentDiscovery,
    loadDatabaseDiscovery,
    discoveredEngines
  });
  const resources = createDatabaseResourceControls({ $, post, state, renderPage, currentDiscovery, archives });
  const openPostgresSetup = createPostgresSetup({
    $,
    post,
    state,
    renderPage,
    reload: loadDatabaseDiscovery,
    edit: connections.open,
    canDevelop: () => selectedProject()?.canDevelopPostgres,
    openDevelopment
  });

  function renderDatabaseDiscovery(project, busy) {
    if (databaseDiscovery?.id !== project.id) {
      databaseDiscovery = { id: project.id };
      $('database-local-form').reset();
      $('database-local-form').hidden = true;
      $('database-local-help').hidden = true;
      setText($('database-local-status'), '');
      $('database-requirements').replaceChildren();
      showMessage($('database-discovery-message'), '');
      showMessage($('database-initialization-message'), '');
      $('database-resources').hidden = true;
      $('database-resource').replaceChildren();
      resources.reset();
      connections.resetInitialization();
      if ($('project-database-discovery').open) void loadDatabaseDiscovery();
    }
    const locked = busy || Boolean(databaseDiscovery.working);
    for (const control of $('database-requirements').querySelectorAll(
      'button:not(.drizzle-confirmation button, .migration-history-controls button), .drizzle-confirmation, .migration-history-controls'
    ))
      control.disabled = locked;
    for (const control of ['database-local-check', 'database-local-preview', 'database-discovery-refresh'])
      $(control).disabled = locked;
    $('database-initialize-submit').disabled =
      locked || $('database-initialize-name').value !== databaseDiscovery.plan?.name;
    resources.render(locked);
  }

  async function loadDatabaseDiscovery(savedRequirementId) {
    const view = databaseDiscovery;
    if (!view || view.working) return;
    view.working = true;
    connections.resetInitialization();
    showMessage($('database-discovery-message'), 'Scanning database configuration…');
    try {
      const data = await request(`/api/projects/${view.id}/database-discovery`, {
        signal: AbortSignal.timeout(25_000)
      });
      if (view !== databaseDiscovery) return;
      view.bindings = data.bindings;
      const sources = new Map(data.bindings.map(item => [item.requirementId, item]));
      const requirements = data.requirements.map(item => {
        const row = document.createElement('li');
        const binding = sources.get(item.id);
        const target = [item.host && `${item.host}:${item.port}`, item.name, item.path]
          .filter(Boolean)
          .join(' / ');
        const verification = binding?.instance.verification?.status;
        const missingVariable = item.environmentFile
          ? `Environment variable ${item.environmentVariable} is missing from ${item.environmentFile}`
          : `Environment variable ${item.environmentVariable} is missing`;
        const status =
          verification === 'connected'
            ? 'Connection previously verified'
            : verification === 'missing'
              ? 'Database is missing'
              : item.status === 'missing' && item.environmentVariable
                ? missingVariable
                : (discoveryStates[item.status] ?? 'Declared dependency');
        const engine =
          { turso: 'Turso', cockroach: 'CockroachDB', singlestore: 'SingleStore' }[item.variant] ??
          discoveredEngines[item.engine];
        row.append([engine, item.source, target].filter(Boolean).join(' · '), ' · ');
        const label = document.createElement('span');
        setText(label, status);
        row.append(label);
        if (item.guidedSetup && ['missing', 'configured', 'placeholder'].includes(item.status)) {
          const setup = document.createElement('button');
          setup.type = 'button';
          setup.className = 'text-button database-connection-action';
          setText(setup, 'Set up PostgreSQL');
          setup.addEventListener('click', () =>
            openPostgresSetup(view.id, selectedProject()?.name || 'project', item)
          );
          row.append(setup);
        }
        if (binding?.shared) {
          const shared = document.createElement('span');
          setText(shared, 'Shared database');
          row.append(' · ', shared);
        }
        if (
          item.environmentEdit ||
          (item.status === 'missing' && item.environmentVariable && ['postgres', 'mysql'].includes(item.engine))
        ) {
          const action = document.createElement('button');
          action.type = 'button';
          action.className = 'text-button database-connection-action';
          setText(action, item.environmentEdit ? 'Edit database connection' : 'Configure database connection');
          action.addEventListener('click', () => connections.open(view.id, item));
          row.append(action);
        }
        if (item.migrationAdapter === 'drizzle') row.append(drizzlePreview(view.id, item));
        return row;
      });
      for (const source of data.migrationSources ?? []) {
        const preview =
          source.adapter === 'alembic'
            ? alembicPreview(view.id, source, data.alembicTargets ?? [])
            : source.adapter === 'ef-core'
              ? efCorePreview(view.id, source, data.efCoreTargets ?? [])
              : source.adapter === 'flyway'
                ? flywayPreview(view.id, source, { historyTargets: data.sqlMigrationTargets })
                : source.adapter === 'liquibase'
                  ? liquibasePreview(view.id, source, { historyTargets: data.sqlMigrationTargets })
                  : undefined;
        if (!preview) continue;
        const row = document.createElement('li');
        row.append(preview);
        requirements.push(row);
      }
      $('database-requirements').replaceChildren(...requirements);
      const local = [
        ...new Map(
          data.bindings
            .filter(
              item => item.instance.provider === 'local' && ['postgres', 'mysql'].includes(item.instance.engine)
            )
            .map(item => [item.instanceId, item])
        ).values()
      ];
      const select = $('database-binding');
      select.replaceChildren(
        ...local.map(({ id, server, instance, shared }) => {
          const label = `${discoveredEngines[instance.engine]} · ${server.host}:${server.port}/${instance.name}`;
          const option = new Option(label, id);
          if (shared) setText(option, `${label} · Shared database`);
          return option;
        })
      );
      const saved =
        sources.get(savedRequirementId) ?? data.bindings.find(item => item.id === view.requestedBinding);
      view.requestedBinding = undefined;
      const matchingTarget = entries => entries.find(item => item.instanceId === saved?.instanceId)?.id;
      const localTarget = matchingTarget(local);
      if (localTarget) select.value = localTarget;
      $('database-local-form').hidden = !local.length;
      const managed = [
        ...new Map(
          data.bindings
            .filter(
              item =>
                ['sqlite', 'local'].includes(item.instance.provider) ||
                (item.instance.provider === 'remote' &&
                  ['postgres', 'mysql', 'sqlserver'].includes(item.instance.engine))
            )
            .map(item => [item.instanceId, item])
        ).values()
      ];
      const targets = $('database-resource');
      const previous = targets.value;
      targets.replaceChildren(
        ...managed.map(
          item =>
            new Option(
              item.instance.path ??
                `${discoveredEngines[item.instance.engine]} · ${item.server.host}:${item.server.port}/${item.instance.name}`,
              item.id
            )
        )
      );
      const remoteTarget = matchingTarget(managed);
      if (remoteTarget) targets.value = remoteTarget;
      else if (managed.some(item => item.id === previous)) targets.value = previous;
      $('database-resources').hidden = !managed.length;
      if (targets.value !== previous) resources.reset();
      showMessage(
        $('database-discovery-message'),
        savedRequirementId && localTarget
          ? 'Database connection saved. Check the target or preview initialization below.'
          : savedRequirementId && remoteTarget
            ? 'Database connection saved. Configure the remote connection below.'
            : savedRequirementId
              ? 'Database connection saved.'
              : data.limited
                ? 'The scan reached its file limit.'
                : data.migrationScanLimited
                  ? 'Some EF Core migration files need review.'
                  : requirements.length
                    ? ''
                    : 'No database configuration was detected.'
      );
      return data.requirements.find(item => item.id === savedRequirementId);
    } catch (error) {
      if (view === databaseDiscovery) showMessage($('database-discovery-message'), errorMessage(error));
    } finally {
      view.working = false;
      if (view === databaseDiscovery) renderPage();
    }
  }

  $('project-database-discovery').addEventListener('toggle', event => {
    if (event.currentTarget.open) void loadDatabaseDiscovery();
    else {
      $('database-local-password').value = '';
      $('database-remote-password').value = '';
      connections.resetInitialization();
    }
  });
  $('database-discovery-refresh').addEventListener('click', () => loadDatabaseDiscovery());
  $('runtime-database-config').addEventListener('click', () => {
    const discovery = $('project-database-discovery');
    discovery.open = true;
    discovery.scrollIntoView({ block: 'start' });
    discovery.querySelector('summary').focus({ preventScroll: true });
  });

  async function openDetectedSetup(requirementId) {
    const project = selectedProject();
    if (!project) return;
    const { requirements } = await request(
      '/api/projects/' + encodeURIComponent(project.id) + '/database-discovery',
      { signal: AbortSignal.timeout(25000) }
    );
    if (selectedId() !== project.id) return;
    const requirement = requirements.find(
      item =>
        item.id === requirementId &&
        item.guidedSetup &&
        ['missing', 'configured', 'placeholder'].includes(item.status)
    );
    if (!requirement) throw new Error('Database configuration changed. Run preflight again.');
    openPostgresSetup(project.id, project.name, requirement);
  }

  function openExisting(id) {
    const panel = $('project-database-discovery');
    if (panel.hidden || !databaseDiscovery) return;
    panel.open = true;
    panel.querySelector('summary').focus();
    databaseDiscovery.requestedBinding = id;
    void loadDatabaseDiscovery();
  }

  return {
    render: renderDatabaseDiscovery,
    openDetectedSetup,
    openExisting,
    clearResourceStatus: resources.clearStatus,
    reload() {
      if ($('project-database-discovery').open) return loadDatabaseDiscovery();
    }
  };
}
