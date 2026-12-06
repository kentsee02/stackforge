import { createComposeDatabaseControls } from '/projects/database/compose.js';
import { createDatabaseArchiveControls } from '/projects/database/archives.js';
import { createDatabaseDiscoveryControls } from '/projects/database/discovery.js';

export function createDatabasePanel({
  $,
  request,
  post,
  renderOutput,
  stackNames,
  diagnosticMessages,
  state,
  selectedId,
  selectedProject,
  renderPage,
  refresh,
  act,
  openDevelopment,
  refreshDevelopment
}) {
  const discoveredEngines = {
    ...stackNames,
    sqlite: 'SQLite',
    sqlserver: 'SQL Server',
    mongodb: 'MongoDB',
    redis: 'Redis'
  };
  const archives = createDatabaseArchiveControls({
    $,
    state,
    selectedId,
    selectedProject,
    discoveredEngines,
    renderPage,
    refresh,
    refreshDevelopment,
    onRestored: () => discovery.clearResourceStatus()
  });
  const compose = createComposeDatabaseControls({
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
  });
  const discovery = createDatabaseDiscoveryControls({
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
  });

  return {
    openExisting({ id, provider }) {
      if (provider === 'docker') compose.openExisting(id);
      else discovery.openExisting(id);
    },
    developmentArchive(mode, id, engine) {
      const binding = { id, development: true, engine };
      if (mode === 'backup') void archives.backup(binding);
      else archives.restore(binding);
    },
    render(project, busy, unavailable) {
      if (project.offline) return;
      compose.render(project, busy, unavailable);
      discovery.render(project, busy || unavailable);
    },
    refresh: compose.refresh,
    reloadDiscovery: discovery.reload,
    openDetectedSetup: discovery.openDetectedSetup,
    clearTransferMessage: archives.clearMessage
  };
}
