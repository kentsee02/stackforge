import { createHmac, randomBytes } from 'node:crypto';
import { resolveStartup } from '../../workspace/service-directories.mjs';
import { localSession } from '../adapters/local.mjs';
import { databaseKey, discoverDatabases } from '../discovery.mjs';
import { migrationImage, runMigrationContainer } from '../docker/migration-container.mjs';
import { validLiquibaseTag } from './liquibase-changelog.mjs';
import { generatedLiquibaseChanges, liquibaseFilters, liquibaseIdentity } from './liquibase-filters.mjs';
import { mysqlHistoryTable } from './mysql-history.mjs';
import {
  badRollback,
  changed,
  flywayInvocation,
  liquibaseInvocation,
  migrationDatabaseIdentity,
  mysqlDatabaseIdentity,
  reviewedHistory,
  rollbackOrder,
  rollbackSql,
  unsafeHistory
} from './native-sql-history.mjs';
import { badSource, nativeSqlTools, readNativeSqlSource } from './native-sql-source.mjs';
import { postgresHistoryTable } from './postgres-history-table.mjs';
import { compareSqlMigrationHistory } from './sql-migration-history.mjs';

export { migrationDatabaseIdentity };

const noChanges = 'There are no eligible migrations for this operation.';
const badTag = 'Choose a unique Liquibase tag recorded in the selected database.';
const badUpdate = 'Liquibase could not verify the filtered changesets against this database.';
const key = randomBytes(32);
const projectId = /^[a-f\d]{64}$/;

export async function nativeSqlMigration({ project, payload, target, client, signal, directory, verifyShared }) {
  const { adapter, operation, mode, sourceId } = payload;
  if (
    !Object.hasOwn(nativeSqlTools, adapter) ||
    !['apply', 'rollback'].includes(operation) ||
    !['preview', 'execute'].includes(mode) ||
    !projectId.test(sourceId ?? '') ||
    !['mysql', 'postgres'].includes(target.engine)
  )
    throw new Error(badSource);
  const mysql = target.engine === 'mysql';
  if (adapter === 'flyway' && operation === 'rollback')
    throw new Error('Flyway rollback requires an eligible Undo tool and migration.');
  const tag = payload.rollbackTag;
  if (
    tag !== undefined &&
    (adapter !== 'liquibase' ||
      operation !== 'rollback' ||
      payload.rollbackCount !== undefined ||
      !validLiquibaseTag(tag))
  )
    throw new Error(badTag);
  const tool = nativeSqlTools[adapter];
  const filters = adapter === 'liquibase' ? liquibaseFilters(payload) : undefined;
  const scanned = await discoverDatabases(project, { includeMigrations: true, includeConnections: true });
  const { identity } = scanned;
  const source = await readNativeSqlSource(
    project,
    adapter,
    sourceId,
    scanned,
    signal,
    filters,
    payload.runtimeClasses
  );
  const history = mysql
    ? mysqlHistoryTable(target.name, payload.table ?? (adapter === 'liquibase' ? 'DATABASECHANGELOG' : tool.table))
    : postgresHistoryTable(payload.schema, payload.table, tool.table);
  if (source.schema && source.schema !== history.schema)
    throw new Error('Choose the history schema declared by this Flyway configuration.');
  const scope = await client.migrationScope();
  const image = await migrationImage(scope.cli, tool.image, mode === 'preview');
  if (!image) throw new Error(changed);
  const credentials = await client.credentials();
  const session = localSession(target, credentials, client.command, signal);
  const compare = () =>
    compareSqlMigrationHistory({
      adapter,
      preview: source.preview,
      history,
      checksums: source.checksums,
      resourcePrefix: source.folder,
      selection: target,
      credentials,
      resolveClient: async () => client,
      signal,
      includeFingerprint: true
    });
  const readIdentity = () =>
    mysql
      ? mysqlDatabaseIdentity(session, scope, target.name, history, adapter)
      : migrationDatabaseIdentity(session, target.name, history, adapter);
  const before = await readIdentity();
  const state = await compare();
  const migrations = source.preview.migrations ?? source.preview.changes;
  const filtered = adapter === 'liquibase' && source.requiresSelection;
  const { applied, pending, recorded } = reviewedHistory(state, migrations, adapter, filtered);
  if (!applied && before.populated) throw new Error(unsafeHistory);
  const rollback = operation === 'rollback';
  const flywayTarget = adapter === 'flyway' && payload.revision !== undefined;
  let applyLimit = migrations.length;
  if (flywayTarget) {
    if (migrations.some(item => item.kind !== 'versioned'))
      throw new Error('Use Automatic when the Flyway source contains repeatable migrations.');
    applyLimit = migrations.findIndex(item => item.version === payload.revision) + 1;
    if (applyLimit <= applied) throw new Error('Choose a revision in the requested migration direction.');
  }
  const count = rollback && !tag ? (payload.rollbackCount ?? 1) : 0;
  if (rollback && !tag && (!Number.isInteger(count) || count < 1 || count > applied)) {
    throw new Error('Choose a rollback count within the applied Liquibase changesets.');
  }
  if (tag && !applied) throw new Error(badTag);
  const order = rollback
    ? await rollbackOrder(
        session,
        target,
        history,
        filtered ? recorded : migrations,
        applied,
        source.folder,
        filtered
      )
    : undefined;
  const orderKey = rollback ? databaseKey(order) : undefined;
  const taggedRows = tag ? order.flatMap((row, index) => (row[5] === tag ? [index] : [])) : [];
  if (tag && taggedRows.length !== 1) throw new Error(badTag);
  let expected = rollback ? applied - count : applyLimit;
  let range = rollback
    ? migrations.slice(expected, applied).reverse()
    : flywayTarget
      ? pending.slice(0, expected - applied)
      : pending;
  if (!tag && (!range.length || expected < 0)) throw new Error(noChanges);
  const undoGroups = rollback && !tag ? source.rollback?.slice(expected, applied).reverse() : undefined;
  const explicit = undoGroups?.length === count && undoGroups.every(group => group);
  async function verify() {
    await scope.verify();
    const current = await readIdentity();
    const currentState = await compare();
    if (databaseKey(current) !== databaseKey(before) || currentState.fingerprint !== state.fingerprint)
      throw new Error(changed);
    if (
      rollback &&
      orderKey !==
        databaseKey(
          await rollbackOrder(
            session,
            target,
            history,
            filtered ? recorded : migrations,
            applied,
            source.folder,
            filtered
          )
        )
    )
      throw new Error(changed);
  }
  const application = 'stackforge_migration_' + randomBytes(12).toString('hex');
  const location = '://127.0.0.1:' + scope.port + '/' + target.name;
  const jdbc = mysql
    ? 'jdbc:mysql' +
      location +
      '?permitMysqlScheme=true&sslMode=trust&useSsl=true&trustServerCertificate=true' +
      '&allowLocalInfile=false&connectionAttributes=stackforgeMigration:' +
      application
    : 'jdbc:postgresql' + location + '?ApplicationName=' + application;
  const runJob = invocation =>
    runMigrationContainer({
      ...scope,
      ...invocation,
      image,
      files: source.files,
      directory,
      signal,
      verify,
      cancel: () => scope.cancel(application)
    });
  const liquibase = ({ command, readOnly = false }) =>
    liquibaseInvocation({
      credentials,
      jdbc,
      history,
      entrypoint: source.entrypoint,
      command,
      count,
      tag,
      mysql,
      filters,
      readOnly
    });
  let undo = explicit && !filtered ? undoGroups.flat() : undefined;
  let reviewedSql;
  if (filtered) {
    try {
      const byIdentity = new Map(recorded.map(item => [liquibaseIdentity(item, source.folder), item]));
      const candidates = rollback
        ? order
            .slice(tag ? taggedRows[0] : 0)
            .reverse()
            .map(([id, author, file]) => byIdentity.get([file, id, author].join('::')))
        : pending;
      const command = rollback ? (tag ? 'rollback-sql' : 'rollback-count-sql') : 'update-sql';
      const output = await runJob(liquibase({ command, readOnly: true }));
      const preview = generatedLiquibaseChanges(output, candidates, source.folder, history.table, rollback);
      if (
        !preview.range.length ||
        (rollback && !tag && preview.range.length !== count) ||
        preview.sql.includes(credentials.password)
      )
        throw new Error();
      range = preview.range;
      expected = applied + (rollback ? -range.length : range.length);
      if (rollback) undo = [preview.sql];
      else reviewedSql = preview.sql;
    } catch (error) {
      if (error.name === 'AbortError' || error.message === changed) throw error;
      throw new Error(rollback ? badRollback : badUpdate);
    }
    await verify();
  } else if (rollback && !undo) {
    if (!tag && !source.structured)
      throw new Error('Each selected changeset needs an explicit rollback statement.');
    const ranges = tag
      ? [taggedRows[0] + 1, taggedRows[0]].map(index => migrations.slice(index, applied).reverse())
      : [range];
    try {
      const output = await runJob(
        liquibase({ command: tag ? 'rollback-sql' : 'rollback-count-sql', readOnly: true })
      );
      const result = rollbackSql(output, ranges, source.folder, tag);
      if (result.sql.includes(credentials.password)) throw new Error(badRollback);
      range = result.range;
      expected = applied - range.length;
      undo = [result.sql];
    } catch (error) {
      if (error.name === 'AbortError' || error.message === changed) throw error;
      throw new Error(badRollback);
    }
    if (!range.length) throw new Error(noChanges);
    await verify();
  }
  const expires =
    mode === 'preview'
      ? String(Date.now() + 5 * 60_000)
      : /^(\d{13})\.[a-f\d]{64}$/.exec(payload.planId ?? '')?.[1];
  const signature = createHmac('sha256', key)
    .update(
      JSON.stringify([
        expires,
        project.id,
        identity,
        sourceId,
        source.fingerprint,
        operation,
        target,
        scope.container,
        image,
        history,
        before,
        state.fingerprint,
        applied,
        expected,
        orderKey,
        tag,
        undo,
        reviewedSql,
        filtered && [
          filters.context,
          filters.labels,
          [...filters.properties],
          range.map(item => liquibaseIdentity(item, source.folder))
        ]
      ])
    )
    .digest('hex');
  const planId = expires + '.' + signature;
  const plan = {
    target,
    tool: tool.name,
    version: tool.version,
    history,
    directory: source.directory,
    ...(tag && { rollbackTag: tag }),
    ...(source.resources.length && { resources: source.resources }),
    ...(flywayTarget && {
      fromRevision: migrations[applied - 1]?.version ?? 'base',
      toRevision: payload.revision
    }),
    ...(reviewedSql && { sql: reviewedSql }),
    migrations: range.map(item => ({
      file: item.file,
      revision: item.version ?? item.description ?? item.author + ':' + item.id
    })),
    ...(undo && { undo })
  };
  if (mode === 'preview') return { status: 'planned', planId, ...plan };
  if (
    !expires ||
    Number(expires) <= Date.now() ||
    payload.planId !== planId ||
    payload.confirmName !== target.name
  )
    throw new Error(changed);

  await verifyShared(target);
  const latest = await discoverDatabases(project, { includeMigrations: true, includeConnections: true });
  if (
    (await readNativeSqlSource(project, adapter, sourceId, latest, signal, filters, payload.runtimeClasses))
      .fingerprint !== source.fingerprint
  )
    throw new Error(changed);
  await resolveStartup(project, [], identity);
  const invocation =
    adapter === 'flyway'
      ? flywayInvocation({
          jdbc,
          credentials,
          history,
          source,
          mysql,
          flywayTarget,
          revision: payload.revision
        })
      : liquibase({ command: rollback ? (tag ? 'rollback' : 'rollback-count') : 'update' });
  try {
    await runJob(invocation);
  } catch (error) {
    if (error.name === 'AbortError' || error.message === changed) throw error;
    if (
      (filtered || source.compiled || source.preview.callbacks?.length) &&
      (mysql || (await compare().catch(() => undefined))?.fingerprint !== state.fingerprint)
    ) {
      return { status: 'execution-partial' };
    }
    return { status: 'execution-failed' };
  }
  try {
    await scope.verify();
    const after = await readIdentity();
    const historyAfter = await compare();
    const verified = reviewedHistory(historyAfter, migrations, adapter, filtered);
    if (
      after.id !== before.id ||
      verified.applied !== expected ||
      (operation === 'apply' && verified.pending.length !== migrations.length - expected) ||
      historyAfter.fingerprint === state.fingerprint
    )
      return { status: 'execution-unverified' };
    const affected = new Set(range.map(item => liquibaseIdentity(item, source.folder)));
    if (filtered) {
      const expectedItems = rollback
        ? recorded.filter(item => !affected.has(liquibaseIdentity(item, source.folder)))
        : [...recorded, ...range];
      const ids = items => items.map(item => liquibaseIdentity(item, source.folder)).sort();
      if (databaseKey(ids(expectedItems)) !== databaseKey(ids(verified.recorded)))
        return { status: 'execution-unverified' };
    }
    if (rollback) {
      const retained = filtered
        ? order.filter(([id, author, file]) => !affected.has([file, id, author].join('::')))
        : order.slice(0, expected);
      if (
        databaseKey(
          await rollbackOrder(
            session,
            target,
            history,
            filtered ? verified.recorded : migrations,
            expected,
            source.folder,
            filtered
          )
        ) !== databaseKey(retained)
      )
        return { status: 'execution-unverified' };
    }
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    return { status: 'execution-unverified' };
  }
  return { status: operation === 'apply' ? 'applied' : 'rolled-back', ...plan };
}
