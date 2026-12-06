import { defaultPorts } from '../../contracts/development-ports.mjs';
import { projectPathKey } from '../../platform/paths.mjs';
import { locationExists } from '../../platform/paths.mjs';
import { discoverDatabases } from '../discovery.mjs';
import { validateLocalTarget } from '../adapters/local.mjs';

export function createDatabaseBindings({ databaseRegistry, projectConfig, managedProjects, findDedicated }) {
  async function verifyShared(project, endpoint) {
    const activeIds = await refreshDatabaseBindings(project.id, true);
    if (databaseRegistry.usesEndpoint(project.id, endpoint, activeIds)) {
      throw new Error('Another project uses this database. Shared databases cannot be deleted from StackForge.');
    }
  }

  async function scanDatabases(project, discovery, activeIds) {
    const { requirements, migrationSources, limited } = discovery ?? (await discoverDatabases(project));
    const recorded = requirements.map(({ environmentEdit, ...item }) => item);
    await databaseRegistry.sync(
      project,
      recorded,
      projectConfig.ports(project).database ?? defaultPorts(project).database,
      () => {
        if (
          !managedProjects().some(
            item => item.id === project.id && projectPathKey(item.path) === projectPathKey(project.path)
          )
        ) {
          throw new Error('The project registration has changed. Refresh Projects and try again.');
        }
      }
    );
    return {
      ...databaseRegistry.view(project, activeIds),
      requirements,
      limited,
      ...(migrationSources && { migrationSources })
    };
  }

  async function refreshDatabaseBindings(except, strict = false) {
    const activeIds = new Set([except]);
    for (const other of managedProjects().filter(item => item.id !== except)) {
      if (!(await locationExists(other.path))) continue;
      activeIds.add(other.id);
      try {
        const scan = await scanDatabases(other);
        if (strict && scan.limited) throw new Error();
      } catch {
        if (strict) throw new Error('StackForge could not verify whether another project uses this database.');
      }
    }
    return activeIds;
  }

  async function localDatabaseTarget(project, bindingId, activeIds) {
    const { bindings } = await scanDatabases(project, undefined, activeIds);
    const binding = bindings.find(item => item.id === bindingId);
    const target = validateLocalTarget(binding?.server, binding?.instance);
    return { binding, target };
  }

  async function resourceBinding(project, id, provider, activeIds) {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))
      throw new Error('Choose an available database binding.');
    if (!provider) {
      const dedicated = await findDedicated(project, id);
      if (dedicated) return dedicated;
    }
    const { bindings, requirements } = await scanDatabases(project, undefined, activeIds);
    const binding = bindings.find(item => item.id === id && (!provider || item.instance.provider === provider));
    if (!binding) throw new Error('Choose an available database binding.');
    if (binding.instance.provider === 'docker' && project.unmanaged) {
      const selection = requirements.find(item => item.id === binding.requirementId);
      if (composeSelection(selection)) return { ...binding, selection };
    }
    return binding;
  }

  const composeSelection = item =>
    item?.kind === 'compose' && item.directory === '.' && ['postgres', 'mysql'].includes(item.engine);

  async function selectedCompose(project, id) {
    const binding = await resourceBinding(project, id, 'docker');
    if (!binding.selection) throw new Error('Choose an available database binding.');
    return binding.selection;
  }

  async function verifyDatabaseDeletion(project, volumeTarget) {
    await scanDatabases(project);
    if (volumeTarget.endpoints?.length) {
      const activeIds = await refreshDatabaseBindings(project.id, true);
      if (
        volumeTarget.endpoints.some(endpoint => databaseRegistry.usesEndpoint(project.id, endpoint, activeIds))
      ) {
        throw new Error('Another project uses this database. Shared databases cannot be deleted from StackForge.');
      }
    }
  }

  async function verifyRestoreTarget(project, target, binding) {
    if (!binding && !target.endpoints?.length) return;
    const activeIds = await refreshDatabaseBindings(project.id, true);
    const current = binding && (await resourceBinding(project, binding.id, undefined, activeIds));
    if (
      (!target.recovery && current?.shared) ||
      target.endpoints?.some(endpoint => databaseRegistry.usesEndpoint(project.id, endpoint, activeIds))
    ) {
      throw new Error('Another project uses this database. Shared databases cannot be restored from StackForge.');
    }
  }

  return {
    scanDatabases,
    refreshDatabaseBindings,
    localDatabaseTarget,
    resourceBinding,
    composeSelection,
    selectedCompose,
    verifyShared,
    verifyDatabaseDeletion,
    verifyRestoreTarget
  };
}
