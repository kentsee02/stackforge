import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { realpath } from 'node:fs/promises';
import { databaseRedactor } from './security/secrets.mjs';
import { databaseOperationLog } from './security/operation-log.mjs';
import { databaseResources } from './resources.mjs';
import { databaseVault } from './security/vault.mjs';
import { DatabaseRegistry } from './registry.mjs';
import { localInstallation, validateLocalTarget } from './adapters/local.mjs';
import { executeInitialization, initializationPlan, publicInitializationPlan } from './initialization.mjs';
import { saveDatabaseEnvironment } from './environment.mjs';
import { postgresSetup } from './prisma-setup.mjs';
import { defaultPorts, projectPathKey } from '../projects/project-config.mjs';
import { locationExists } from '../platform/paths.mjs';
import { commandDiagnostic } from '../projects/project-diagnostics.mjs';
import { discoverDatabases } from './discovery.mjs';
import { developmentProviders } from './development.mjs';
import { cloudDatabaseLifecycle } from './cloud/lifecycle.mjs';
import { previewDrizzle } from './migrations/drizzle-preview.mjs';
import { previewAlembic } from './migrations/alembic-preview.mjs';
import { compareAlembicHistory } from './migrations/alembic-history.mjs';
import { scanEfCore } from './migrations/ef-core-preview.mjs';
import { compareEfCoreHistory, efCoreHistoryTable } from './migrations/ef-core-history.mjs';
import { postgresHistoryTargets } from './migrations/postgres-history.mjs';
import { previewFlyway } from './migrations/flyway-preview.mjs';
import { previewLiquibase } from './migrations/liquibase-preview.mjs';
import { postgresHistoryTable } from './migrations/postgres-history-table.mjs';
import { compareSqlMigrationHistory } from './migrations/sql-migration-history.mjs';
import { sqlServerHistoryTable, sqlServerHistoryTargets } from './migrations/sql-server-history.mjs';
import { mysqlHistoryTable, mysqlHistoryTargets } from './migrations/mysql-history.mjs';
import { nativeSqlMigration } from './migrations/native-sql-migrations.mjs';
import { nativeAlembicMigration } from './migrations/native-alembic.mjs';
import { nativeEfCoreMigration } from './migrations/native-ef-core.mjs';
import { databaseDockerEnvironment } from './docker/compose.mjs';

export function createDatabaseWorkflows({ stateDir, projectDatabase, projectOperationActive, databaseAdapters, projectConfig, managedProjects,
  runtime, removals, configWrites, localDatabase, isClosing }) {
  const redactDatabase = databaseRedactor(process.env);
  const databaseLog = databaseOperationLog(stateDir ? join(dirname(stateDir), 'database-operations.jsonl') : false);
  const databaseRegistry = new DatabaseRegistry(stateDir ? join(dirname(stateDir), 'databases.json') : undefined);
  const stagingRoot = stateDir ? join(dirname(stateDir), 'stackforge-backup-work') : tmpdir();
  const databaseWrites = new Map();
  const vault = databaseAdapters.vault ?? databaseVault(stateDir ? join(dirname(stateDir), 'credentials') : undefined);
  async function verifyShared(project, endpoint) {
    const activeIds = await refreshDatabaseBindings(project.id, true);
    if (databaseRegistry.usesEndpoint(project.id, endpoint, activeIds)) {
      throw new Error('Another project uses this database. Shared databases cannot be deleted from StackForge.');
    }
  }
  const cloud = cloudDatabaseLifecycle({ registry: databaseRegistry, vault, available: Boolean(stateDir),
    fetchImpl: databaseAdapters.neonFetch, verifyShared });
  const development = developmentProviders({ registry: databaseRegistry, vault, dockerOptions: databaseAdapters.developmentPostgres,
    nativeOptions: databaseAdapters.nativeDevelopment, directory: stateDir ? join(dirname(stateDir), 'native-databases') : undefined,
    verifyShared });
  const resources = databaseResources({ registry: databaseRegistry, projectDatabase, directory: stagingRoot,
    vault, ...databaseAdapters,
    resolveLocalClient: development.client, resolveDedicated: development.archiveTarget });
  let transfer;

  async function scanDatabases(project, discovery, activeIds) {
    const { requirements, migrationSources, limited } = discovery ?? await discoverDatabases(project);
    const recorded = requirements.map(({ environmentEdit, ...item }) => item);
    await databaseRegistry.sync(project, recorded, projectConfig.ports(project).database ?? defaultPorts(project).database, () => {
      if (!managedProjects().some(item => item.id === project.id && projectPathKey(item.path) === projectPathKey(project.path))) {
        throw new Error('The project registration has changed. Refresh Projects and try again.');
      }
    });
    return { ...databaseRegistry.view(project, activeIds), requirements, limited, ...(migrationSources && { migrationSources }) };
  }

  async function refreshDatabaseBindings(except, strict = false) {
    const activeIds = new Set([except]);
    for (const other of managedProjects().filter(item => item.id !== except)) {
      if (!await locationExists(other.path)) continue;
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
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('Choose an available database binding.');
    if (!provider) {
      const dedicated = await development.archiveBinding(project, id);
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

  const composeSelection = item => item?.kind === 'compose' && item.directory === '.' && ['postgres', 'mysql'].includes(item.engine);

  async function selectedCompose(project, id) {
    const binding = await resourceBinding(project, id, 'docker');
    if (!binding.selection) throw new Error('Choose an available database binding.');
    return binding.selection;
  }

  async function verifyDatabaseDeletion(project, volumeTarget) {
    await scanDatabases(project);
    if (volumeTarget.endpoints?.length) {
      const activeIds = await refreshDatabaseBindings(project.id, true);
      if (volumeTarget.endpoints.some(endpoint => databaseRegistry.usesEndpoint(project.id, endpoint, activeIds))) {
        throw new Error('Another project uses this database. Shared databases cannot be deleted from StackForge.');
      }
    }
  }

  async function verifyRestoreTarget(project, target, binding) {
    if (!binding && !target.endpoints?.length) return;
    const activeIds = await refreshDatabaseBindings(project.id, true);
    const current = binding && await resourceBinding(project, binding.id, undefined, activeIds);
    if ((!target.recovery && current?.shared) || target.endpoints?.some(endpoint => databaseRegistry.usesEndpoint(project.id, endpoint, activeIds))) {
      throw new Error('Another project uses this database. Shared databases cannot be restored from StackForge.');
    }
  }

  async function inspect(project, view, { includeCapabilities, logs, requested }) {
    if (view === 'database-development') return development.inspect(project);
    if (view === 'database-cloud') return cloud.inspect(project);
    if (view === 'database-discovery') {
      const activeIds = await refreshDatabaseBindings(project.id);
      const [scanned, ef] = await Promise.all([
        discoverDatabases(project, { includeMigrations: true, includeConnections: true }),
        scanEfCore(project)
      ]);
      const discovery = await scanDatabases(project, scanned, activeIds);
      const alembicTargets = [], efCoreTargets = [], sqlMigrationTargets = [];
      const hasAlembic = scanned.migrationSources.some(source => source.adapter === 'alembic');
      const hasSqlMigrations = scanned.migrationSources.some(source => ['flyway', 'liquibase'].includes(source.adapter));
      if (hasAlembic || ef.sources.length || hasSqlMigrations) {
        const container = await development.historyTarget(project).catch(() => undefined);
        if (hasAlembic || hasSqlMigrations) {
          const targets = postgresHistoryTargets(scanned).map(item => item.public);
          if (container) targets.unshift(container);
          if (hasAlembic) alembicTargets.push(...targets);
          if (hasSqlMigrations) {
            const mysql = await development.historyTarget(project, 'mysql').catch(() => undefined);
            sqlMigrationTargets.push(...targets, ...(mysql ? [mysql] : []), ...mysqlHistoryTargets(scanned).map(item => item.public));
          }
        }
        if (ef.sources.length) {
          if (container) efCoreTargets.push(container);
          const sqlServer = await development.historyTarget(project, 'sqlserver').catch(() => undefined);
          if (sqlServer) efCoreTargets.push(sqlServer);
          efCoreTargets.push(...postgresHistoryTargets(scanned, { efCore: true }).map(item => item.public));
          efCoreTargets.push(...sqlServerHistoryTargets(scanned).map(item => item.public));
        }
      }
      return { ...discovery, alembicTargets, efCoreTargets, sqlMigrationTargets, migrationSources: [...scanned.migrationSources, ...ef.sources], migrationScanLimited: ef.limited,
        bindings: discovery.bindings.map(item => ({
          ...item,
          ...(item.instance.provider === 'remote' && { profileSaved: Boolean(databaseRegistry.profile(project.id, item.instanceId)) }),
          ...(process.platform === 'win32' && item.instance.provider === 'local' && item.instance.engine === 'sqlserver' && { nativeSqlServerRecovery: true })
        })) };
    }
    if (view === 'database-delete') {
      if (['starting', 'running', 'stopping'].includes(runtime.status(project).status)) {
        throw new Error('Stop the project before deleting its database.');
      }
      const target = await projectDatabase.databaseDeletionTarget(project, projectConfig.ports(project));
      const { volume } = target;
      await verifyDatabaseDeletion(project, target);
      return { volume };
    }
    let selection, services, binding;
    if (project.unmanaged) {
      const { requirements, bindings } = await scanDatabases(project);
      const options = requirements.filter(composeSelection).map(item => ({
        id: bindings.find(binding => binding.requirementId === item.id)?.id, name: item.key, engine: item.engine, selection: item
      })).filter(item => item.id);
      services = options.map(({ id, name, engine }) => ({ id, name, engine }));
      const target = requested ? options.find(item => item.id === requested) : options[0];
      if (requested && !target) throw new Error('Choose an available database binding.');
      selection = target?.selection;
      binding = target?.id;
    }
    let result;
    try { result = await projectDatabase.database(project, projectConfig.ports(project), logs, includeCapabilities, selection); }
    catch (error) {
      if ((services?.length ?? 0) < 2) throw error;
      const message = redactDatabase.text(error.message);
      return { services, binding, error: message.split('\n')[0].trim(), diagnostic: commandDiagnostic(message) };
    }
    if (services?.length) Object.assign(result, { services, binding });
    if (includeCapabilities && result.capabilities.restore) {
      try { await verifyRestoreTarget(project, result); }
      catch (error) {
        result.capabilities.restore = false;
        result.restoreHint = redactDatabase.text(error.message).split('\n')[0];
      }
    }
    if (includeCapabilities && result.capabilities.delete) {
      try { await verifyDatabaseDeletion(project, result); }
      catch (error) {
        result.capabilities.delete = false;
        result.deleteHint = redactDatabase.text(error.message).split('\n')[0];
      }
    }
    delete result.endpoints;
    return result;
  }

  function transferBlocked(project) {
    return isClosing() || transfer || databaseWrites.size || removals.has(project.path) || configWrites.has(project.path) || projectOperationActive(project);
  }

  function trackTransfer(project, controller, done, action) {
    const active = { path: project.path, projectId: project.id, controller, action,
      id: randomUUID(), startedAt: new Date().toISOString() };
    active.done = done.finally(() => { active.finished = true; });
    transfer = active;
    return { done: active.done, release() { if (transfer === active) transfer = undefined; } };
  }

  function startArchive(project, action, controller, { bindingId, temporaryFile, receiveBackup, approval, confirmedTarget, recovery }) {
    const { signal } = controller;
    const done = (async () => {
      const binding = bindingId ? await resourceBinding(project, bindingId) : undefined;
      const ports = projectConfig.ports(project);
      const record = action === 'preview' ? undefined : databaseLog.begin(project, 'database-' + action, binding?.instanceId);
      try {
        let result;
        if (action === 'backup') {
          result = await resources.backup(project, binding, ports, signal, await temporaryFile(), recovery);
        } else {
          const verify = target => verifyRestoreTarget(project, target, binding);
          const prepared = action === 'preview' && await resources.preparePreview(project, binding, ports, signal, verify, recovery);
          const file = await receiveBackup(binding?.instance.engine ?? project.database);
          if (action === 'preview') result = await resources.preview(project, binding, ports, file, signal, verify, prepared);
          else result = await resources.restore(project, binding, ports, file, approval, confirmedTarget, signal, verify, recovery);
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
    const done = projectDatabase.databaseBackup(project, projectConfig.ports(project), undefined, controller.signal).then(async result => {
      await record('succeeded');
      return result;
    }, async error => {
      await record(error.name === 'AbortError' || controller.signal.aborted ? 'cancelled' : 'failed');
      throw error;
    });
    return trackTransfer(project, controller, done, 'database-backup');
  }

  async function trackWrite(project, controller, done, action, canCancel = false) {
    databaseWrites.set(project.path, { done, controller, action, canCancel, projectId: project.id,
      id: randomUUID(), startedAt: new Date().toISOString() });
    try { return await done; }
    finally { databaseWrites.delete(project.path); }
  }

  async function resourceAction(project, action, payload, controller) {
    if (databaseWrites.size || transfer || removals.has(project.path) || configWrites.has(project.path) || projectOperationActive(project)) {
      throw new Error('Wait for the current project operation to finish.');
    }
    if (action === 'database-cloud') {
      const { mode } = payload;
      if (!['authorize', 'disconnect', 'preview', 'create', 'refresh', 'start', 'suspend', 'save', 'delete-preview', 'delete'].includes(mode)) {
        throw new Error('Choose a cloud database operation.');
      }
      if (['preview', 'delete-preview'].includes(mode)) return cloud.action(project, payload, controller.signal);
      if (['suspend', 'save', 'delete'].includes(mode) && ['starting', 'running', 'stopping'].includes(runtime.status(project).status)) {
        throw new Error('Stop the project before changing its cloud database.');
      }
      const activity = 'database-cloud-' + mode;
      const record = databaseLog.begin(project, activity);
      const done = cloud.action(project, payload, controller.signal).then(async result => {
        await record('succeeded');
        return result;
      }, async error => {
        await record(controller.signal.aborted ? 'cancelled' : 'failed');
        throw error;
      });
      return trackWrite(project, controller, done, activity);
    }
    if (action === 'database-native-migration') {
      const execute = payload.mode === 'execute';
      const activity = payload.operation === 'rollback' ? 'database-rollback' : 'database-migrate';
      if (execute && ['starting', 'running', 'stopping'].includes(runtime.status(project).status)) {
        throw new Error('Stop the project before applying database migrations.');
      }
      const { signal } = controller;
      const run = async () => {
        const record = execute ? databaseLog.begin(project, activity) : undefined;
        try {
          const postgres = await development.historyTarget(project);
          const sqlAdapter = ['flyway', 'liquibase'].includes(payload.adapter);
          const selection = postgres ?? (sqlAdapter ? await development.historyTarget(project, 'mysql') :
            payload.adapter === 'ef-core' ? await development.historyTarget(project, 'sqlserver') : undefined);
          if (!selection || selection.id !== payload.targetId) throw new Error(sqlAdapter
            ? 'Choose the project-owned PostgreSQL or MySQL database for native migrations.'
            : payload.adapter === 'ef-core' ? 'Choose the project-owned PostgreSQL or SQL Server database for EF Core migrations.'
              : 'Choose the project-owned PostgreSQL database for native migrations.');
          const { engine, host, name, port } = selection;
          const target = { engine, host, name, port };
          const client = await development.client(project, target, signal, selection.id);
          const migrate = payload.adapter === 'alembic' ? nativeAlembicMigration :
            payload.adapter === 'ef-core' ? nativeEfCoreMigration : nativeSqlMigration;
          const result = await migrate({ project, payload, target, client, signal, directory: stagingRoot,
            async verifyShared(endpoint) {
              const activeIds = await refreshDatabaseBindings(project.id, true);
              if (databaseRegistry.usesEndpoint(project.id, endpoint, activeIds)) throw new Error('A shared database cannot be migrated from StackForge.');
            } });
          await record?.(['applied', 'rolled-back'].includes(result.status) ? 'succeeded' : 'failed');
          return result;
        } catch (error) {
          await record?.(signal.aborted ? 'cancelled' : 'failed');
          throw error;
        }
      };
      return execute ? trackWrite(project, controller, run(), activity, true) : run();
    }
    if (action === 'database-flyway-preview' || action === 'database-liquibase-preview') {
      const flyway = action === 'database-flyway-preview';
      const { sourceId, targetId, schema, table } = payload;
      const { signal } = controller;
      if (targetId === undefined) return (flyway ? previewFlyway : previewLiquibase)(project, sourceId, signal);
      const scanned = await discoverDatabases(project, { includeMigrations: true, includeConnections: true });
      const source = scanned.migrationSources.find(item => item.id === sourceId && item.adapter === (flyway ? 'flyway' : 'liquibase'));
      if (!source) throw new Error('Choose a detected migration configuration.');
      const scan = await (flyway ? previewFlyway : previewLiquibase)(project, sourceId, signal, { history: flyway, scanned });
      const preview = scan.result ?? scan;
      if (preview.status !== 'ready') return preview;
      const invalid = 'Choose an available migration database and rescan if it changed.';
      const options = await historySelection(project, targetId, signal, scanned, invalid, { mysql: true });
      const defaultTable = flyway ? 'flyway_schema_history' :
        options.selection.engine === 'mysql' ? 'DATABASECHANGELOG' : 'databasechangelog';
      const history = options.selection.engine === 'mysql' ?
        mysqlHistoryTable(options.selection.name, table === undefined ? defaultTable : table) :
        postgresHistoryTable(schema, table, defaultTable);
      const resourcePrefix = [source.directory === '.' ? '' : source.directory, source.resourceRoot].filter(Boolean).join('/');
      const database = await compareSqlMigrationHistory({ adapter: source.adapter, preview, history, checksums: scan.checksums,
        resourcePrefix: resourcePrefix ? resourcePrefix + '/' : '', ...options });
      return { ...preview, database };
    }
    if (action === 'database-ef-core-preview') {
      const { signal } = controller;
      const { targetId, groupId, schema, table } = payload;
      const preview = await scanEfCore(project, { sourceId: payload.sourceId ?? null, signal });
      if (targetId === undefined || preview.status !== 'ready') return preview;
      const group = preview.groups.find(item => item.id === groupId);
      if (!group) throw new Error('Choose a verified EF Core DbContext and rescan if it changed.');
      const invalid = 'Choose an available EF Core database target and rescan if it changed.';
      const scanned = await discoverDatabases(project, { includeConnections: true });
      const options = await historySelection(project, targetId, signal, scanned, invalid, { efCore: true });
      const history = (options.selection.engine === 'sqlserver' ? sqlServerHistoryTable : efCoreHistoryTable)(schema, table);
      const database = await compareEfCoreHistory({ group, history, ...options });
      return { ...preview, database };
    }
    if (action === 'database-alembic-preview') {
      const { signal } = controller;
      const { sourceId, targetId, schema, table } = payload;
      if (targetId === undefined) return previewAlembic(project, sourceId, signal);
      const invalid = 'Choose an available Alembic PostgreSQL target and rescan if it changed.';
      if (typeof targetId !== 'string' || !/^[a-f0-9]{64}$/.test(targetId)) throw new Error(invalid);
      const scanned = await discoverDatabases(project, { includeMigrations: true, includeConnections: true });
      const preview = await previewAlembic(project, sourceId, signal, scanned);
      if (preview.status !== 'ready') return preview;
      const options = await historySelection(project, targetId, signal, scanned, invalid);
      const history = postgresHistoryTable(schema, table, 'alembic_version');
      const database = await compareAlembicHistory({ revisions: preview.revisions, history, ...options });
      return { ...preview, database };
    }
    if (action === 'database-drizzle-preview' || action === 'database-drizzle-apply') {
      const { signal } = controller;
      if (payload.operation !== undefined && !['apply', 'rollback'].includes(payload.operation)) throw new Error('Choose a valid migration operation.');
      const rollback = payload.operation === 'rollback' ? { revision: payload.revision, scriptFile: payload.scriptFile } : undefined;
      const options = { project, requirementId: payload.requirementId, command: localDatabase.command,
        resolveClient: target => development.client(project, target, signal), probe: localDatabase.probe, signal, rollback,
        databaseFile: payload.databaseFile, historyCheck: payload.historyCheck, hostedFetch: databaseAdapters.hostedFetch,
        async resolveManaged(engine, directory) {
          const target = await development.historyTarget(project, engine);
          if (target?.directory === directory) return target;
        } };
      if (action === 'database-drizzle-preview') return previewDrizzle(options);
      if (['starting', 'running', 'stopping'].includes(runtime.status(project).status)) {
        throw new Error('Stop the project before applying database migrations.');
      }
      const activity = rollback ? 'database-rollback' : 'database-migrate';
      const record = databaseLog.begin(project, activity);
      const done = previewDrizzle({ ...options, approval: payload, async verifyTarget(target) {
        if (target.engine === 'sqlite') {
          const selected = projectPathKey(target.file);
          for (const other of managedProjects().filter(item => item.id !== project.id)) {
            const root = await realpath(other.path).catch(() => other.path);
            const within = relative(projectPathKey(root), selected);
            if (!within || isAbsolute(within) || within === '..' || within.startsWith('..' + sep)) continue;
            const { bindings, limited } = await scanDatabases(other);
            if (limited) throw new Error('StackForge could not verify whether another project uses this database.');
            for (const { instance } of bindings.filter(item => item.instance.provider === 'sqlite')) {
              const path = resolve(root, instance.path);
              const actual = await realpath(path).catch(() => path);
              if (projectPathKey(actual) === selected) {
                throw new Error('Another project uses this SQLite database file.');
              }
            }
          }
          return;
        }
        const activeIds = await refreshDatabaseBindings(project.id, true);
        if (databaseRegistry.usesEndpoint(project.id, target, activeIds)) {
          const engine = target.engine === 'mysql' ? 'MySQL' : 'PostgreSQL';
          throw new Error('Another project uses this ' + engine + ' database. Choose a separate database for guided setup.');
        }
      } }).then(async result => {
        await record(['applied', 'rolled-back'].includes(result.status) ? 'succeeded' : 'failed');
        return result;
      }, async error => {
        await record(signal.aborted ? 'cancelled' : 'failed');
        throw error;
      });
      return trackWrite(project, controller, done, activity, true);
    }
    if (action === 'database-sqlite-create' && ['starting', 'running', 'stopping'].includes(runtime.status(project).status)) {
      throw new Error('Stop the project before initializing its database.');
    }
    const setupWrites = action === 'database-postgres-setup' && ['create', 'save', 'migrate'].includes(payload.mode);
    const developmentWrite = action === 'database-development' && payload.mode !== 'preview';
    const setupActivity = setupWrites ? { migrate: 'database-migrate', create: 'database-initialize', save: 'database-connection-config' }[payload.mode] : undefined;
    const activity = setupActivity ?? (developmentWrite && ['create', 'start', 'stop', 'save', 'delete'].includes(payload.mode) ? action + '-' + payload.mode :
      action === 'database-remote-profile' && ['save', 'remove'].includes(payload.mode) ? action + '-' + payload.mode :
      action === 'database-sqlite-create' ? 'database-initialize' : action === 'database-connection-config' ? action : undefined);
    if (action === 'database-development' && !developmentWrite) return development.action(project, payload, controller.signal);
    if ((action === 'database-connection-config' || setupWrites || developmentWrite) &&
        ['starting', 'running', 'stopping'].includes(runtime.status(project).status)) {
      throw new Error(developmentWrite ? 'Stop the project before changing its dedicated database.' :
        'Stop the project before saving its database connection.');
    }
    async function recordWrite(name, write, instanceId) {
      const record = databaseLog.begin(project, name, instanceId);
      try {
        const result = await write();
        await record('succeeded');
        return result;
      } catch (error) {
        await record(controller.signal.aborted ? 'cancelled' : 'failed');
        throw error;
      }
    }
    const done = (async () => {
      if (action === 'database-development') {
        const write = () => development.action(project, payload, controller.signal);
        return developmentWrite ? recordWrite(action + '-' + payload.mode, write) : write();
      }
      if (action === 'database-connection-config') {
        return recordWrite(action, () => saveDatabaseEnvironment(project, payload, controller.signal));
      }
      if (action === 'database-postgres-setup') {
        const verifyTarget = async target => {
          const activeIds = await refreshDatabaseBindings(project.id, true);
          if (databaseRegistry.usesEndpoint(project.id, target, activeIds)) {
            throw new Error('Another project uses this PostgreSQL database. Choose a separate database for guided setup.');
          }
        };
        const record = setupActivity ? databaseLog.begin(project, setupActivity) : undefined;
        try {
          const result = await postgresSetup({ project, payload, command: localDatabase.command, prismaCommand: databaseAdapters.prismaCommand,
            resolveClient: target => development.client(project, target, controller.signal),
            installation: { ...localDatabase, directory: stagingRoot },
            signal: controller.signal, verifyTarget });
          await record?.(['check', 'configure', 'ready'].includes(result.status) ? 'succeeded' : 'failed');
          return result;
        } catch (error) {
          await record?.(controller.signal.aborted ? 'cancelled' : 'failed');
          throw error;
        }
      }
      if (action === 'database-local-status') return resources.testLocalConnection(project, await resourceBinding(project, payload.bindingId, 'local'), controller.signal, payload.directory);
      const binding = await resourceBinding(project, payload.bindingId, action === 'database-remote-profile' ? 'remote' : 'sqlite');
      if (action === 'database-remote-profile') {
        const write = () => resources.profile(project, binding, payload, controller.signal);
        return ['save', 'remove'].includes(payload.mode) ? recordWrite(action + '-' + payload.mode, write, binding.instanceId) : write();
      }
      if (action === 'database-sqlite-inspect') return resources.inspectSqlite(project, binding, controller.signal);
      if (payload.confirmPath !== binding.instance.path) throw new Error('Type the exact SQLite file path to confirm creation.');
      return recordWrite('database-initialize', () => resources.createSqlite(project, binding, undefined, controller.signal), binding.instanceId);
    })();
    return trackWrite(project, controller, done, activity);
  }

  async function historySelection(project, targetId, signal, scanned, invalid, options) {
    if (typeof targetId !== 'string' || !/^[a-f0-9]{64}$/.test(targetId)) throw new Error(invalid);
    const local = [...postgresHistoryTargets(scanned, options),
      ...(options?.efCore ? sqlServerHistoryTargets(scanned) : []),
      ...(options?.mysql ? mysqlHistoryTargets(scanned) : [])].find(item => item.public.id === targetId);
    let selection = local?.public;
    if (!selection) {
      for (const engine of options?.mysql ? ['postgres', 'mysql'] : options?.efCore ? ['postgres', 'sqlserver'] : ['postgres']) {
        const container = await development.historyTarget(project, engine).catch(() => undefined);
        if (container?.id === targetId) { selection = container; break; }
      }
    }
    if (!selection) throw new Error(invalid);
    return { selection, credentials: local?.credentials, sslmode: local?.sslmode,
      command: localDatabase.command, probe: localDatabase.probe, signal,
      async resolveClient(target) {
        try { return await development.client(project, target, signal,
          selection.projectPostgres || selection.projectMysql || selection.projectSqlServer ? selection.id : undefined); }
        catch (error) {
          if (error.name === 'AbortError') throw error;
          throw Object.assign(new Error(invalid), { code: 'target-changed' });
        }
      }
    };
  }

  async function localAction(project, action, payload, controller) {
    if (action === 'database-initialize' && ['starting', 'running', 'stopping'].includes(runtime.status(project).status)) {
      throw new Error('Stop the project before initializing its database.');
    }
    const work = (async () => {
      const activeIds = await refreshDatabaseBindings(project.id);
      const { binding, target } = await localDatabaseTarget(project, payload.bindingId, activeIds);
      const client = await development.client(project, target, controller.signal);
      if (action === 'database-local-check') return { installation: client ? await client.installation(localDatabase.probe) :
        await localInstallation(target, localDatabase) };
      const credentials = { user: payload.user, password: payload.password };
      const options = { project, binding, target, credentials, schema: payload.schema === true,
        command: client?.command ?? localDatabase.command, signal: controller.signal };
      if (action === 'database-initialization-plan') {
        const inspected = await initializationPlan(options);
        if (inspected.state.fingerprint) await databaseRegistry.verify(binding.instanceId, inspected.state);
        const plan = publicInitializationPlan(inspected);
        if (binding.shared) plan.steps = [];
        return plan;
      }
      const record = databaseLog.begin(project, action, binding.instanceId);
      try {
        const result = await executeInitialization({ ...options, id: payload.planId, confirmName: payload.confirmName,
          revalidate: async () => {
            const activeIds = await refreshDatabaseBindings(project.id, true);
            const current = await localDatabaseTarget(project, binding.id, activeIds);
            if (current.binding.shared || JSON.stringify(current.target) !== JSON.stringify(target)) {
              throw new Error('A shared or changed database cannot be initialized.');
            }
          },
          recordMigration: (digest, outcome) => databaseRegistry.migration(project.id, binding.instanceId, digest, outcome),
          recordVerification: state => databaseRegistry.verify(binding.instanceId, state)
        });
        await record('succeeded');
        return result;
      } catch (error) {
        await record(error.name === 'AbortError' ? 'cancelled' : 'failed');
        throw error;
      }
    });
    if (action === 'database-initialize') {
      if (databaseWrites.size || transfer || removals.size || projectOperationActive(project) || configWrites.has(project.path)) {
        throw new Error('Wait for the current project operation to finish.');
      }
      return trackWrite(project, controller, work(), action);
    }
    return work();
  }

  async function shutdown() {
    transfer?.controller.abort();
    for (const { controller } of databaseWrites.values()) controller.abort();
    await Promise.allSettled([transfer?.done, ...[...databaseWrites.values()].map(item => item.done)]);
    await databaseLog.pending;
    await databaseRegistry.pending.catch(() => {});
  }

  function operation(project) {
    if (databaseWrites.has(project.path)) return 'databaseInitialization';
    if (transfer?.path === project.path) return 'databaseTransfer';
  }

  function blocksProjectAction(project, action) {
    return Boolean(operation(project)) || (action === 'database-delete' && databaseWrites.size > 0);
  }

  function tasks() {
    return [...databaseWrites.values(), transfer].filter(task => task?.action && !task.finished).map(task => {
      const { id, projectId, action, startedAt, controller, canCancel } = task;
      const stopping = controller.signal.aborted;
      return { id, projectId, action, startedAt, status: stopping ? 'cancelling' : 'running', canCancel: Boolean(canCancel) && !stopping };
    });
  }

  function cancelTask(id) {
    const task = [...databaseWrites.values()].find(item => item.id === id && item.canCancel);
    if (!task || task.controller.signal.aborted) return false;
    task.controller.abort();
    return true;
  }

  async function cleanupReplacedClone(id) {
    const project = { id };
    const record = databaseLog.begin(project, 'database-profile-cleanup');
    try {
      await removeDatabaseProfiles(project);
      await databaseRegistry.remove(id);
      await record('succeeded');
    } catch (error) {
      await record('failed');
      throw error;
    }
  }

  async function removeDatabaseProfiles(project) {
    await resources.removeProfiles(project);
    await cloud.removeProfile(project);
  }

  function runProjectAction(project, action, ports, payload, options) {
    if (action === 'database-delete') {
      return projectDatabase.removeDatabase(project, ports, payload.confirmVolume, options.signal,
        target => verifyDatabaseDeletion(project, target));
    }
    const chooseDatabase = payload.bindingId === undefined ? undefined : () => selectedCompose(project, payload.bindingId);
    return projectDatabase.changeDatabase(project, action, ports, { ...options, chooseDatabase });
  }

  async function launcherEnvironment(project, ports, signal) {
    const target = await projectDatabase.databaseTarget(project, ports, signal);
    await target.verifyLauncher();
    return { ...databaseDockerEnvironment(), COMPOSE_FILE: target.config.composeFile };
  }

  return { inspect, resourceAction, localAction, runProjectAction, launcherEnvironment, startArchive, startLegacyBackup, transferBlocked, stagingRoot,
    redact: redactDatabase.text, shutdown, scan: scanDatabases,
    operation, blocksProjectAction, cleanupReplacedClone, removeProfiles: removeDatabaseProfiles,
    removeRegistration: id => databaseRegistry.remove(id), record: databaseLog.begin, activity: databaseLog.recent,
    recentTasks: databaseLog.recentFor, tasks, cancelTask, overview: projects => databaseRegistry.overview(projects),
    async guardDevelopmentRemoval(project) {
      await development.guardRemoval(project);
      await cloud.guardRemoval(project);
    } };
}
