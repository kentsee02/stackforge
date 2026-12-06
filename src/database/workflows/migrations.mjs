import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { projectPathKey } from '../../platform/paths.mjs';
import { discoverDatabases } from '../discovery.mjs';
import { previewDrizzle } from '../migrations/drizzle-preview.mjs';
import { previewAlembic } from '../migrations/alembic-preview.mjs';
import { compareAlembicHistory } from '../migrations/alembic-history.mjs';
import { scanEfCore } from '../migrations/ef-core-preview.mjs';
import { compareEfCoreHistory, efCoreHistoryTable } from '../migrations/ef-core-history.mjs';
import { postgresHistoryTargets } from '../migrations/postgres-history.mjs';
import { previewFlyway } from '../migrations/flyway-preview.mjs';
import { previewLiquibase } from '../migrations/liquibase-preview.mjs';
import { postgresHistoryTable } from '../migrations/postgres-history-table.mjs';
import { compareSqlMigrationHistory } from '../migrations/sql-migration-history.mjs';
import { sqlServerHistoryTable, sqlServerHistoryTargets } from '../migrations/sql-server-history.mjs';
import { mysqlHistoryTable, mysqlHistoryTargets } from '../migrations/mysql-history.mjs';
import { nativeSqlMigration } from '../migrations/native-sql-migrations.mjs';
import { nativeAlembicMigration } from '../migrations/native-alembic.mjs';
import { nativeEfCoreMigration } from '../migrations/native-ef-core.mjs';

export function createMigrationWorkflows({
  development,
  runtime,
  localDatabase,
  databaseAdapters,
  stagingRoot,
  databaseRegistry,
  databaseLog,
  bindings,
  managedProjects,
  trackWrite
}) {
  const { scanDatabases, refreshDatabaseBindings } = bindings;

  async function nativeMigration(project, payload, controller) {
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
        const selection =
          postgres ??
          (sqlAdapter
            ? await development.historyTarget(project, 'mysql')
            : payload.adapter === 'ef-core'
              ? await development.historyTarget(project, 'sqlserver')
              : undefined);
        if (!selection || selection.id !== payload.targetId)
          throw new Error(
            sqlAdapter
              ? 'Choose the project-owned PostgreSQL or MySQL database for native migrations.'
              : payload.adapter === 'ef-core'
                ? 'Choose the project-owned PostgreSQL or SQL Server database for EF Core migrations.'
                : 'Choose the project-owned PostgreSQL database for native migrations.'
          );
        const { engine, host, name, port } = selection;
        const target = { engine, host, name, port };
        const client = await development.client(project, target, signal, selection.id);
        const migrate =
          payload.adapter === 'alembic'
            ? nativeAlembicMigration
            : payload.adapter === 'ef-core'
              ? nativeEfCoreMigration
              : nativeSqlMigration;
        const result = await migrate({
          project,
          payload,
          target,
          client,
          signal,
          directory: stagingRoot,
          async verifyShared(endpoint) {
            const activeIds = await refreshDatabaseBindings(project.id, true);
            if (databaseRegistry.usesEndpoint(project.id, endpoint, activeIds))
              throw new Error('A shared database cannot be migrated from StackForge.');
          }
        });
        await record?.(['applied', 'rolled-back'].includes(result.status) ? 'succeeded' : 'failed');
        return result;
      } catch (error) {
        await record?.(signal.aborted ? 'cancelled' : 'failed');
        throw error;
      }
    };
    return execute ? trackWrite(project, controller, run(), activity, true) : run();
  }

  async function sqlPreview(project, payload, controller, action) {
    const flyway = action === 'database-flyway-preview';
    const { sourceId, targetId, schema, table } = payload;
    const { signal } = controller;
    if (targetId === undefined) return (flyway ? previewFlyway : previewLiquibase)(project, sourceId, signal);
    const scanned = await discoverDatabases(project, { includeMigrations: true, includeConnections: true });
    const source = scanned.migrationSources.find(
      item => item.id === sourceId && item.adapter === (flyway ? 'flyway' : 'liquibase')
    );
    if (!source) throw new Error('Choose a detected migration configuration.');
    const scan = flyway
      ? await previewFlyway(project, sourceId, signal, { history: true, scanned })
      : await previewLiquibase(project, sourceId, signal, { scanned });
    const preview = 'result' in scan ? scan.result : scan;
    if (preview.status !== 'ready') return preview;
    const invalid = 'Choose an available migration database and rescan if it changed.';
    const options = await historySelection(project, targetId, signal, scanned, invalid, { mysql: true });
    const defaultTable = flyway
      ? 'flyway_schema_history'
      : options.selection.engine === 'mysql'
        ? 'DATABASECHANGELOG'
        : 'databasechangelog';
    const history =
      options.selection.engine === 'mysql'
        ? mysqlHistoryTable(options.selection.name, table === undefined ? defaultTable : table)
        : postgresHistoryTable(schema, table, defaultTable);
    const resourceRoot = 'resourceRoot' in source ? source.resourceRoot : undefined;
    const resourcePrefix = [source.directory === '.' ? '' : source.directory, resourceRoot]
      .filter(Boolean)
      .join('/');
    const database = await compareSqlMigrationHistory({
      adapter: flyway ? 'flyway' : 'liquibase',
      preview,
      history,
      checksums: 'checksums' in scan ? scan.checksums : undefined,
      resourcePrefix: resourcePrefix ? resourcePrefix + '/' : '',
      ...options
    });
    return { ...preview, database };
  }

  async function efCorePreview(project, payload, controller) {
    const { signal } = controller;
    const { targetId, groupId, schema, table } = payload;
    const preview = await scanEfCore(project, { sourceId: payload.sourceId ?? null, signal });
    if (targetId === undefined || preview.status !== 'ready') return preview;
    const group = preview.groups.find(item => item.id === groupId);
    if (!group) throw new Error('Choose a verified EF Core DbContext and rescan if it changed.');
    const invalid = 'Choose an available EF Core database target and rescan if it changed.';
    const scanned = await discoverDatabases(project, { includeConnections: true });
    const options = await historySelection(project, targetId, signal, scanned, invalid, { efCore: true });
    const history = (options.selection.engine === 'sqlserver' ? sqlServerHistoryTable : efCoreHistoryTable)(
      schema,
      table
    );
    const database = await compareEfCoreHistory({ group, history, ...options });
    return { ...preview, database };
  }

  async function alembicPreview(project, payload, controller) {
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

  async function drizzle(project, payload, controller, action) {
    const { signal } = controller;
    if (payload.operation !== undefined && !['apply', 'rollback'].includes(payload.operation))
      throw new Error('Choose a valid migration operation.');
    const rollback =
      payload.operation === 'rollback'
        ? { revision: payload.revision, scriptFile: payload.scriptFile }
        : undefined;
    const options = {
      project,
      requirementId: payload.requirementId,
      command: localDatabase.command,
      approval: undefined,
      verifyTarget: undefined,
      resolveClient: target => development.client(project, target, signal),
      probe: localDatabase.probe,
      signal,
      rollback,
      databaseFile: payload.databaseFile,
      historyCheck: payload.historyCheck,
      hostedFetch: databaseAdapters.hostedFetch,
      async resolveManaged(engine, directory) {
        const target = await development.historyTarget(project, engine);
        if (target?.directory === directory) return target;
      }
    };
    if (action === 'database-drizzle-preview') return previewDrizzle(options);
    if (['starting', 'running', 'stopping'].includes(runtime.status(project).status)) {
      throw new Error('Stop the project before applying database migrations.');
    }
    const activity = rollback ? 'database-rollback' : 'database-migrate';
    const record = databaseLog.begin(project, activity);
    const done = previewDrizzle({
      ...options,
      approval: payload,
      async verifyTarget(target) {
        if (target.engine === 'sqlite') {
          const selected = projectPathKey(target.file);
          for (const other of managedProjects().filter(item => item.id !== project.id)) {
            const root = await realpath(other.path).catch(() => other.path);
            const within = relative(projectPathKey(root), selected);
            if (!within || isAbsolute(within) || within === '..' || within.startsWith('..' + sep)) continue;
            const { bindings, limited } = await scanDatabases(other);
            if (limited)
              throw new Error('StackForge could not verify whether another project uses this database.');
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
          throw new Error(
            'Another project uses this ' + engine + ' database. Choose a separate database for guided setup.'
          );
        }
      }
    }).then(
      async result => {
        await record(['applied', 'rolled-back'].includes(result.status) ? 'succeeded' : 'failed');
        return result;
      },
      async error => {
        await record(signal.aborted ? 'cancelled' : 'failed');
        throw error;
      }
    );
    return trackWrite(project, controller, done, activity, true);
  }

  async function historySelection(project, targetId, signal, scanned, invalid, options) {
    if (typeof targetId !== 'string' || !/^[a-f0-9]{64}$/.test(targetId)) throw new Error(invalid);
    const local = [
      ...postgresHistoryTargets(scanned, options),
      ...(options?.efCore ? sqlServerHistoryTargets(scanned) : []),
      ...(options?.mysql ? mysqlHistoryTargets(scanned) : [])
    ].find(item => item.public.id === targetId);
    let selection = local?.public;
    if (!selection) {
      for (const engine of options?.mysql
        ? ['postgres', 'mysql']
        : options?.efCore
          ? ['postgres', 'sqlserver']
          : ['postgres']) {
        const container = await development.historyTarget(project, engine).catch(() => undefined);
        if (container?.id === targetId) {
          selection = container;
          break;
        }
      }
    }
    if (!selection) throw new Error(invalid);
    return {
      selection,
      credentials: local?.credentials,
      sslmode: local && 'sslmode' in local ? local.sslmode : undefined,
      command: localDatabase.command,
      probe: localDatabase.probe,
      signal,
      async resolveClient(target) {
        try {
          return await development.client(
            project,
            target,
            signal,
            selection.projectPostgres || selection.projectMysql || selection.projectSqlServer
              ? selection.id
              : undefined
          );
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          throw Object.assign(new Error(invalid), { code: 'target-changed' });
        }
      }
    };
  }

  return {
    'database-native-migration': nativeMigration,
    'database-flyway-preview': sqlPreview,
    'database-liquibase-preview': sqlPreview,
    'database-ef-core-preview': efCorePreview,
    'database-alembic-preview': alembicPreview,
    'database-drizzle-preview': drizzle,
    'database-drizzle-apply': drizzle
  };
}
