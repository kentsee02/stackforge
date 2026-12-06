import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databaseName, databaseConnectionValue } from '../discovery.mjs';
import { localSession, localhostEndpoint, validateLocalTarget } from '../adapters/local.mjs';
import { queryLocalSqlServer, sqlServerAuth } from '../adapters/sql-server-session.mjs';
import { resolveStartup } from '../../workspace/service-directories.mjs';
import { run } from '../../platform/process.mjs';
import { drizzleHistoryEntries, matchDrizzleHistory } from './drizzle-history.mjs';
import { reviewedSqlServerDrizzle } from './drizzle-sql-server.mjs';

const loopback = ['127.0.0.1', '::1', 'localhost'];
const verifyFailed = 'Could not verify the configured Drizzle database.';
const writeUnverified = 'Guided migration writes require a verified recovery path for this database dialect.';
const typeMismatch = () => Object.assign(new Error(verifyFailed), { code: 'dialect-target-mismatch' });

function authFrom(config, engine) {
  if (config.credentials) return config.credentials;
  const input = typeof config.value === 'string' && config.value.trim();
  const canonical = engine === 'sqlserver' ? input : databaseConnectionValue(input, engine);
  if (!canonical) return;
  const uri = URL.parse(canonical);
  if (
    !uri ||
    (engine === 'sqlserver' && !['sqlserver:', 'mssql:'].includes(uri.protocol)) ||
    canonical.length > 4096 ||
    uri.hash
  )
    return;
  try {
    return { user: decodeURIComponent(uri.username), password: decodeURIComponent(uri.password), uri };
  } catch {
    /* Invalid escaping is an incomplete connection. */
  }
}

function fieldsStatus(tables, columns) {
  if (!Array.isArray(tables) || tables.length !== 1 || !['BASE TABLE', 'r'].includes(tables[0]))
    return { conflict: true };
  if (columns.join(',') === 'created_at,hash,id') return { upgrade: true };
  if (columns.join(',') !== 'applied_at,created_at,hash,id,name') return { conflict: true };
  return {};
}

async function cockroachState(session, target, config) {
  const read = async sql => JSON.parse(await session.query(sql, target.name));
  const [name, version] = await read('SELECT json_build_array(current_database(), version())');
  if (name !== target.name || !/^CockroachDB\b/.test(version ?? '')) throw typeMismatch();
  const identity = await read(
    'SELECT json_build_array(crdb_internal.cluster_id()::text, oid::text) FROM pg_catalog.pg_database WHERE datname = current_database()'
  );
  if (!/^[\da-f-]{36}$/i.test(identity[0] ?? '') || !/^\d+$/.test(identity[1] ?? '')) throw typeMismatch();
  const { historySchema: schema, historyTable: table } = config;
  if (/^pg_|^(?:information_schema|crdb_internal)$/i.test(schema)) return { conflict: true };
  const [tables, populated] = await read(`SELECT json_build_array(
    coalesce((SELECT json_agg(table_type) FROM information_schema.tables WHERE table_schema='${schema}' AND table_name='${table}'),'[]'::json),
    EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','pg_extension','information_schema','crdb_internal')
      AND NOT (table_schema='${schema}' AND table_name='${table}')))`);
  if (!tables.length) return { rows: [], conflict: populated };
  if (tables.length !== 1 || tables[0] !== 'BASE TABLE') return { conflict: true };
  const columns = await read(`SELECT coalesce(json_agg(column_name ORDER BY column_name),'[]'::json)
    FROM [SHOW COLUMNS FROM "${schema}"."${table}"] WHERE NOT is_hidden;`);
  const layout = fieldsStatus(tables, columns);
  if (layout.upgrade || layout.conflict) return layout;
  const snapshot = await read(`SELECT json_build_array(crdb_internal.cluster_id()::text, current_database(),
    coalesce((SELECT json_agg(json_build_array(created_at::text,hash,name) ORDER BY id) FROM
      (SELECT created_at, hash, name, id FROM "${schema}"."${table}" ORDER BY id LIMIT 201) AS history),'[]'::json))`);
  if (snapshot[0] !== identity[0] || snapshot[1] !== target.name) throw typeMismatch();
  return { rows: snapshot[2], conflict: !snapshot[2].length && populated };
}

async function singleStoreState(session, target, config) {
  const read = sql => session.query(sql, target.name);
  const [name, version, node] = (await read('SELECT DATABASE(), @@memsql_version, @@memsql_id;')).split('\t');
  if (name !== target.name || !/^\d+\.\d+/.test(version ?? '') || !node) throw typeMismatch();
  const table = config.historyTable;
  const rowsOf = value => (value ? value.split(/\r?\n/) : []);
  const output = rowsOf(
    await read(`SELECT TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='${table}';
    SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME<>'${table}';`)
  );
  const count = output.pop();
  if (!/^\d+$/.test(count ?? '')) throw typeMismatch();
  if (!output.length) return { rows: [], conflict: count !== '0' };
  const columns = rowsOf(
    await read(`SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()
    AND TABLE_NAME='${table}' ORDER BY COLUMN_NAME;`)
  );
  const layout = fieldsStatus(output, columns);
  if (layout.upgrade || layout.conflict) return layout;
  const lines = rowsOf(
    await read(`SELECT DATABASE(), @@memsql_version, @@memsql_id;
    SELECT CAST(created_at AS CHAR), HEX(hash), HEX(name) FROM \`${table}\` ORDER BY id LIMIT 201;`)
  );
  if (lines.shift() !== [name, version, node].join('\t')) throw typeMismatch();
  const decode = text =>
    typeof text === 'string' && /^(?:[a-f\d]{2}){1,150}$/i.test(text)
      ? Buffer.from(text, 'hex').toString('utf8')
      : null;
  const rows = lines.map(line => {
    const [when, hash, tag] = line.split('\t');
    return [when, decode(hash), decode(tag)];
  });
  return { rows, conflict: !rows.length && count !== '0' };
}

export function sqlServerDrizzleHistorySql({ historySchema: schema, historyTable: table }) {
  const relation = `[${schema}].[${table}]`;
  return `SET NOCOUNT ON;
SET LOCK_TIMEOUT 4000;
SELECT CONCAT('target:', DB_NAME(), ':', DB_ID());
DECLARE @id int=OBJECT_ID(N'${relation}');
DECLARE @populated bit=CASE WHEN EXISTS (SELECT 1 FROM sys.objects WHERE is_ms_shipped=0 AND type IN ('U','V','FN','P','TR')
  AND object_id<>COALESCE(@id,0)) THEN 1 ELSE 0 END;
IF @id IS NULL BEGIN
  SELECT CASE WHEN HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','VIEW DEFINITION')=1 THEN 'absent:' + CONVERT(varchar(1),@populated) ELSE 'permission' END;
END ELSE IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE object_id=@id AND is_memory_optimized=0)
  OR EXISTS (SELECT 1 FROM sys.security_predicates WHERE target_object_id=@id)
  OR EXISTS (SELECT 1 FROM sys.columns WHERE object_id=@id AND (is_computed=1 OR is_hidden=1))
  SELECT 'conflict';
ELSE BEGIN
  DECLARE @columns nvarchar(512)=(SELECT STRING_AGG(CONVERT(nvarchar(max),name), ',') WITHIN GROUP (ORDER BY name)
    FROM sys.columns WHERE object_id=@id);
  IF @columns=N'created_at,hash,id' SELECT 'upgrade';
  ELSE IF @columns<>N'applied_at,created_at,hash,id,name' SELECT 'conflict';
  ELSE BEGIN
    SELECT CONCAT('present:', @id, ':', @populated);
    EXEC sys.sp_executesql N'SELECT TOP (201) CONCAT(CONVERT(varchar(32),created_at), ''|'',
      CASE WHEN DATALENGTH(CONVERT(varchar(max),hash))=64 THEN CONVERT(varchar(64),hash) ELSE ''invalid'' END, ''|'',
      CASE WHEN DATALENGTH(CONVERT(nvarchar(max),name))<=300 THEN CONVERT(varchar(600),CONVERT(varbinary(300),CONVERT(nvarchar(150),name)),2) ELSE ''invalid'' END)
      FROM ${relation} ORDER BY id;';
  END;
END;`;
}

export function parseSqlServerDrizzleHistory(output, name) {
  const [database, header, ...values] = output
    .trim()
    .split(/\r?\n/)
    .map(line => line.trimEnd());
  if (!new RegExp('^target:' + name + ':[1-9]\\d*$').test(database)) throw typeMismatch();
  if (header === 'permission') throw Object.assign(new Error(verifyFailed), { issue: 'permission' });
  if (header === 'upgrade') return { upgrade: true };
  if (header === 'absent:0') return { rows: [], database, relation: null };
  const relation = /^present:([1-9]\d*):([01])$/.exec(header ?? '');
  if (!relation || (!values.length && relation[2] === '1')) return { conflict: true };
  return {
    database,
    relation: relation[1],
    rows: values.map(line => {
      const [when, hash, hex, extra] = line.split('|');
      const tag =
        !extra && /^(?:[a-f\d]{4}){1,150}$/i.test(hex ?? '') ? Buffer.from(hex, 'hex').toString('utf16le') : null;
      return [when, hash, tag];
    })
  };
}

export async function previewAdditionalDrizzle({
  project,
  identity,
  requirement,
  config,
  migration,
  respond,
  signal,
  command = run,
  probe,
  resolveClient,
  resolveManaged,
  approval,
  rollback,
  verifyTarget,
  readFiles
}) {
  if (rollback || (approval && config.engine !== 'mssql')) throw new Error(writeUnverified);
  if (migration.format !== 'v1') return respond('files-unavailable');
  const engine = requirement.engine;
  let target, client, auth;
  if (requirement.status === 'configured') {
    if (!loopback.includes(requirement.host)) return respond('dialect-remote-target');
    const host =
      requirement.host === 'localhost' ? await localhostEndpoint(requirement.port, probe) : requirement.host;
    if (!host) return respond('loopback-ambiguous');
    target = { host, name: requirement.name, port: requirement.port, engine };
    auth = authFrom(config, engine);
  } else if (config.engine === 'mssql') {
    target = await resolveManaged?.('sqlserver', requirement.directory);
  }
  if (
    !target ||
    !databaseName.test(target.name ?? '') ||
    !target.port ||
    (engine === 'sqlserver' && /^(?:master|tempdb|model|msdb)$/i.test(target.name))
  )
    return respond('dialect-preview');
  const fields = { target: { host: target.host, port: target.port, name: target.name } };
  if (!auth && !target.projectSqlServer) return respond('dialect-preview', fields);
  await resolveStartup(project, [], identity);
  let state, readState;
  try {
    if (engine === 'sqlserver') {
      if (/^(?:sys|information_schema)$/i.test(config.historySchema)) return respond('history-conflict', fields);
      client = await resolveClient?.(target);
      const credentials = sqlServerAuth(auth);
      if (!client?.sqlServerQuery && (!credentials || target.projectSqlServer))
        return respond('dialect-preview', fields);
      const sql = sqlServerDrizzleHistorySql(config);
      const url = auth?.uri;
      if (url && [...url.searchParams.keys()].some(key => !['trustServerCertificate', 'encrypt'].includes(key)))
        return respond('dialect-preview', fields);
      const trustServerCertificate =
        config.connectionFields?.options?.trustServerCertificate === true ||
        url?.searchParams.get('trustServerCertificate') === 'true';
      readState = async () =>
        parseSqlServerDrizzleHistory(
          client?.sqlServerQuery
            ? await client.sqlServerQuery(sql)
            : await queryLocalSqlServer(target, credentials, sql, { command, signal, trustServerCertificate }),
          target.name
        );
      state = await readState();
    } else {
      const checked = validateLocalTarget(target, target);
      const ssl = config.connectionFields?.ssl;
      const sslmode =
        auth.uri?.searchParams.get('sslmode') ??
        (ssl === true ? 'require' : ssl === false ? 'disable' : (ssl ?? 'prefer'));
      if (
        (engine === 'postgres' &&
          (!['disable', 'prefer', 'require', 'verify-full'].includes(sslmode) ||
            (auth.uri && [...auth.uri.searchParams.keys()].some(key => key !== 'sslmode')))) ||
        (engine === 'mysql' && (auth.uri?.search || (ssl !== undefined && ssl !== false)))
      )
        return respond('dialect-preview', fields);
      const noLoginFile = join(tmpdir(), 'stackforge-login-disabled-' + randomUUID());
      const invoke =
        engine === 'postgres'
          ? command
          : (program, args, options) =>
              command(
                program,
                args.filter(arg => arg !== '--no-login-paths'),
                { ...options, env: { ...options.env, MYSQL_TEST_LOGIN_FILE: noLoginFile } }
              );
      const session = localSession({ ...checked, sslmode }, auth, invoke, signal);
      state = await (engine === 'postgres' ? cockroachState : singleStoreState)(session, checked, config);
    }
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    return respond(
      error.issue ?? (error.code === 'dialect-target-mismatch' ? error.code : 'dialect-connection'),
      fields
    );
  }
  if (state.upgrade) return respond('history-upgrade-required', fields);
  const { files } = migration;
  const applied = !state.conflict && matchDrizzleHistory(files, state.rows, true);
  if (!applied) return respond('history-conflict', fields);
  fields.migrations = drizzleHistoryEntries(files, applied, requirement);
  if (engine === 'sqlserver' && client?.migrationScope)
    return reviewedSqlServerDrizzle({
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
    });
  if (approval) throw new Error(writeUnverified);
  return respond(applied.size === files.length ? 'current' : 'pending', fields);
}
