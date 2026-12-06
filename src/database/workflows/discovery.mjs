import { discoverDatabases } from '../discovery.mjs';
import { scanEfCore } from '../migrations/ef-core-preview.mjs';
import { postgresHistoryTargets } from '../migrations/postgres-history.mjs';
import { mysqlHistoryTargets } from '../migrations/mysql-history.mjs';
import { sqlServerHistoryTargets } from '../migrations/sql-server-history.mjs';

export function databaseDiscovery({ bindings, databaseRegistry, development }) {
  const { scanDatabases, refreshDatabaseBindings } = bindings;

  return async function inspectDiscovery(project) {
    const activeIds = await refreshDatabaseBindings(project.id);
    const [scanned, ef] = await Promise.all([
      discoverDatabases(project, { includeMigrations: true, includeConnections: true }),
      scanEfCore(project)
    ]);
    const discovery = await scanDatabases(project, scanned, activeIds);
    const alembicTargets = [],
      efCoreTargets = [],
      sqlMigrationTargets = [];
    const hasAlembic = scanned.migrationSources.some(source => source.adapter === 'alembic');
    const hasSqlMigrations = scanned.migrationSources.some(source =>
      ['flyway', 'liquibase'].includes(source.adapter)
    );
    if (hasAlembic || ef.sources.length || hasSqlMigrations) {
      const container = await development.historyTarget(project).catch(() => undefined);
      if (hasAlembic || hasSqlMigrations) {
        const targets = postgresHistoryTargets(scanned).map(item => item.public);
        if (container) targets.unshift(container);
        if (hasAlembic) alembicTargets.push(...targets);
        if (hasSqlMigrations) {
          const mysql = await development.historyTarget(project, 'mysql').catch(() => undefined);
          sqlMigrationTargets.push(
            ...targets,
            ...(mysql ? [mysql] : []),
            ...mysqlHistoryTargets(scanned).map(item => item.public)
          );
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
    return {
      ...discovery,
      alembicTargets,
      efCoreTargets,
      sqlMigrationTargets,
      migrationSources: [...scanned.migrationSources, ...ef.sources],
      migrationScanLimited: ef.limited,
      bindings: discovery.bindings.map(item => ({
        ...item,
        ...(item.instance.provider === 'remote' && {
          profileSaved: Boolean(databaseRegistry.profile(project.id, item.instanceId))
        }),
        ...(process.platform === 'win32' &&
          item.instance.provider === 'local' &&
          item.instance.engine === 'sqlserver' && { nativeSqlServerRecovery: true })
      }))
    };
  };
}
