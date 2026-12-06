// @ts-check
import { discoverDatabases } from '../discovery.mjs';
import { scanEfCore } from '../migrations/ef-core-preview.mjs';
import { postgresHistoryTargets } from '../migrations/postgres-history.mjs';
import { mysqlHistoryTargets } from '../migrations/mysql-history.mjs';
import { sqlServerHistoryTargets } from '../migrations/sql-server-history.mjs';

/** @param {{ bindings: any, databaseRegistry: any, development: any }} options */
export function databaseDiscovery({ bindings, databaseRegistry, development }) {
  const { scanDatabases, refreshDatabaseBindings } = bindings;

  /** @param {import('../../contracts/project-record.mjs').ProjectRecord} project */
  return async function inspectDiscovery(project) {
    const activeIds = await refreshDatabaseBindings(project.id);
    const [scanned, ef] = await Promise.all([
      discoverDatabases(project, { includeMigrations: true, includeConnections: true }),
      scanEfCore(project)
    ]);
    const discovery = await scanDatabases(project, scanned, activeIds);
    /** @type {any[]} */
    const alembicTargets = [];
    /** @type {any[]} */
    const efCoreTargets = [];
    /** @type {any[]} */
    const sqlMigrationTargets = [];
    const hasAlembic = (scanned.migrationSources ?? []).some(
      (/** @type {any} */ source) => source.adapter === 'alembic'
    );
    const hasSqlMigrations = (scanned.migrationSources ?? []).some((/** @type {any} */ source) =>
      ['flyway', 'liquibase'].includes(source.adapter)
    );
    const efSources = ef.sources ?? [];
    const scannedWithConnections = /** @type {any} */ (scanned);
    if (hasAlembic || efSources.length || hasSqlMigrations) {
      const container = await development.historyTarget(project).catch(() => undefined);
      if (hasAlembic || hasSqlMigrations) {
        const targets = postgresHistoryTargets(scannedWithConnections).map(item => item.public);
        if (container) targets.unshift(container);
        if (hasAlembic) alembicTargets.push(...targets);
        if (hasSqlMigrations) {
          const mysql = await development.historyTarget(project, 'mysql').catch(() => undefined);
          sqlMigrationTargets.push(
            ...targets,
            ...(mysql ? [mysql] : []),
            ...mysqlHistoryTargets(scannedWithConnections).map(item => item.public)
          );
        }
      }
      if (efSources.length) {
        if (container) efCoreTargets.push(container);
        const sqlServer = await development.historyTarget(project, 'sqlserver').catch(() => undefined);
        if (sqlServer) efCoreTargets.push(sqlServer);
        efCoreTargets.push(
          ...postgresHistoryTargets(scannedWithConnections, { efCore: true }).map(item => item.public)
        );
        efCoreTargets.push(...sqlServerHistoryTargets(scannedWithConnections).map(item => item.public));
      }
    }
    return {
      ...discovery,
      alembicTargets,
      efCoreTargets,
      sqlMigrationTargets,
      migrationSources: [...(scanned.migrationSources ?? []), ...efSources],
      migrationScanLimited: ef.limited,
      bindings: discovery.bindings.map((/** @type {any} */ item) => ({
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
