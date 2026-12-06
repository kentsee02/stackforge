import { createHmac, randomBytes } from 'node:crypto';
import { discoverDatabases } from '../discovery.mjs';
import { throwIfCancelled } from '../../platform/process.mjs';
import { resolveStartup } from '../../workspace/service-directories.mjs';
import { drizzleHistoryEntries } from './drizzle-history.mjs';
import { efSqlServerStatements, sqlServerMigrationTransaction } from './ef-core-tsql.mjs';

const signingKey = randomBytes(32);
const changed = 'The Drizzle migration preview changed. Check again before applying.';
const literal = text => "N'" + text.replaceAll("'", "''") + "'";
const serializeFiles = ({ format, files }) =>
  JSON.stringify([format, files.map(({ file, hash, when }) => [file, hash, when])]);

function transaction({ target, fingerprint, config, state, pending, statements, applicationName }) {
  const { historySchema: schema, historyTable: table } = config;
  const relation = `[${schema}].[${table}]`;
  const lookup = 'OBJECT_ID(' + literal(relation) + ')';
  const sameRows = (rows, relationId) => {
    const expected = JSON.stringify(rows.map(([when, hash, name]) => ({ when, hash, name })));
    const query =
      'SELECT @rows=(SELECT CONVERT(varchar(32),created_at) [when], CONVERT(varchar(64),hash) [hash], ' +
      `CONVERT(nvarchar(150),name) [name] FROM ${relation} WITH (TABLOCKX,HOLDLOCK) ORDER BY id FOR JSON PATH, INCLUDE_NULL_VALUES);`;
    return `IF ${lookup} IS NULL OR ${lookup}<>${relationId} OR EXISTS (SELECT 1 FROM sys.security_predicates WHERE target_object_id=${lookup})
      THROW 51000, 'Drizzle history table changed', 1;
      EXEC sys.sp_executesql ${literal(query)}, N'@rows nvarchar(max) OUTPUT', @rows OUTPUT;
      IF ISNULL(@rows,N'[]') COLLATE Latin1_General_100_BIN2<>${literal(expected)} THROW 51000, 'Unexpected Drizzle history', 1;`;
  };
  const prepare = state.relation
    ? sameRows(state.rows, state.relation)
    : `IF ${lookup} IS NOT NULL OR EXISTS (
    SELECT 1 FROM sys.objects WHERE is_ms_shipped=0 AND type IN ('U','V','FN','P','TR')) THROW 51000, 'Drizzle database changed', 1;
    IF SCHEMA_ID(${literal(schema)}) IS NULL EXEC sys.sp_executesql ${literal('CREATE SCHEMA [' + schema + ']')};
    CREATE TABLE ${relation} (id bigint IDENTITY PRIMARY KEY, hash text NOT NULL, created_at bigint, name text,
      applied_at datetime2 NOT NULL DEFAULT GETUTCDATE());`;
  const rows = pending.map(file => [String(file.when), file.hash, file.tag]);
  const inserts = rows.map(
    ([when, hash, name]) =>
      `INSERT INTO ${relation}(hash,created_at,name) VALUES (${literal(hash)},${when},${literal(name)});`
  );
  return sqlServerMigrationTransaction({
    target,
    identity: fingerprint,
    applicationName,
    lock: 'StackForge:Drizzle',
    prepare: prepare + `\nDECLARE @historyTable int=${lookup};`,
    statements,
    verify:
      `IF ${lookup}<>@historyTable THROW 51000, 'Drizzle history table changed', 1;\n` +
      inserts.join('\n') +
      '\n' +
      sameRows([...state.rows, ...rows], '@historyTable')
  });
}

export async function reviewedSqlServerDrizzle({
  project,
  identity,
  requirement,
  target,
  client,
  config,
  migration,
  readFiles,
  readState,
  state,
  applied,
  approval,
  verifyTarget,
  respond,
  fields,
  signal
}) {
  const pending = migration.files.filter(file => !applied.has(file));
  if (!pending.length) {
    if (approval) throw new Error(changed);
    return respond('current', fields);
  }
  const groups = pending.map(file => efSqlServerStatements(file.sql));
  const prefix = requirement.directory === '.' ? '' : requirement.directory + '/';
  const reviewSql = pending.map(file => '-- ' + prefix + file.file + '\n' + file.sql).join('\n\n');
  if (groups.some(group => !group) || groups.flat().length > 1024 || Buffer.byteLength(reviewSql) > 192 * 1024) {
    if (approval) throw new Error(changed);
    return respond('pending', { ...fields, applyBlocked: true });
  }
  const scope = await client.migrationScope();
  const fingerprint = await scope.identity();
  const expires = approval
    ? /^(\d{13})\.[a-f\d]{64}$/.exec(approval.planId ?? '')?.[1]
    : String(Date.now() + 300000);
  const filesKey = serializeFiles(migration);
  const planId =
    expires +
    '.' +
    createHmac('sha256', signingKey)
      .update(
        JSON.stringify([
          expires,
          identity,
          project.id,
          requirement.id,
          target,
          scope.container,
          fingerprint,
          config,
          state,
          filesKey
        ])
      )
      .digest('hex');
  if (!approval) return respond('pending', { ...fields, planId, reviewSql });
  if (
    !expires ||
    Number(expires) <= Date.now() ||
    approval.planId !== planId ||
    approval.confirmName !== target.name
  )
    throw new Error(changed);
  await verifyTarget(target);
  await resolveStartup(project, [], identity);
  const current = await discoverDatabases(project, { includeConnections: true });
  if (
    JSON.stringify(current.connections.get(requirement.id)) !== JSON.stringify(config) ||
    serializeFiles(await readFiles()) !== filesKey ||
    JSON.stringify(await readState()) !== JSON.stringify(state) ||
    (await scope.identity()) !== fingerprint
  )
    throw new Error(changed);
  await scope.verify();
  throwIfCancelled(signal);
  const applicationName = 'stackforge_migration_' + randomBytes(12).toString('hex');
  try {
    await scope.query(
      transaction({ target, fingerprint, config, state, pending, statements: groups.flat(), applicationName }),
      { timeout: 140000 }
    );
  } catch (error) {
    await scope.cancel(applicationName).catch(() => {});
    if (error.name === 'AbortError') throw error;
    return respond('apply-failed', fields);
  }
  try {
    const after = await readState();
    const expected = [...state.rows, ...pending.map(file => [String(file.when), file.hash, file.tag])];
    if ((await scope.identity()) !== fingerprint || JSON.stringify(after.rows) !== JSON.stringify(expected))
      return respond('apply-unverified', fields);
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    return respond('apply-unverified', fields);
  }
  return respond('applied', {
    ...fields,
    migrations: drizzleHistoryEntries(migration.files, new Set(migration.files), requirement)
  });
}
