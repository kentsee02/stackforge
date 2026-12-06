import { databaseKey } from '../discovery/shared.mjs';
import { liquibaseIdentity } from './liquibase-filters.mjs';

export const changed = 'The migration plan changed or expired. Preview it again.';
export const unsafeHistory = 'Check the migration history and target database before preparing a write.';
export const badRollback = 'Liquibase could not generate reviewable rollback SQL for this range.';

export async function migrationDatabaseIdentity(session, name, { schema, table }, adapter) {
  const tracking = adapter === 'liquibase' ? "'databasechangeloglock','" + table + "'" : "'" + table + "'";
  const userSchema =
    adapter === 'ef-core' && schema !== 'public'
      ? "n.nspname='" + schema + "'"
      : "n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'";
  const result = JSON.parse(
    await session.query(
      'BEGIN READ ONLY; SET LOCAL search_path = pg_catalog; ' +
        'SELECT jsonb_build_array(current_database(), pg_postmaster_start_time()::text, ' +
        '(SELECT oid::text FROM pg_database WHERE datname=current_database()), ' +
        'EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ' +
        userSchema +
        " AND c.relkind IN ('r','p','v','m','S','f','c') AND NOT (n.nspname='" +
        schema +
        "' AND c.relname IN (" +
        tracking +
        '))) ' +
        'OR EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ' +
        userSchema +
        ') ' +
        'OR EXISTS (SELECT FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE ' +
        userSchema +
        " AND t.typtype IN ('e','d','r','m'))); COMMIT;",
      name
    )
  );
  if (
    !Array.isArray(result) ||
    result.length !== 4 ||
    result[0] !== name ||
    !result[1] ||
    !/^\d+$/.test(result[2]) ||
    typeof result[3] !== 'boolean'
  )
    throw new Error(unsafeHistory);
  return { id: databaseKey(result.slice(0, 3)), startedAt: result[1], oid: result[2], populated: result[3] };
}

export async function mysqlDatabaseIdentity(session, scope, name, history, adapter) {
  const first = await scope.snapshot();
  const tracked =
    adapter === 'liquibase' ? "'DATABASECHANGELOGLOCK','" + history.table + "'" : "'" + history.table + "'";
  const raw = await session.query(
    'SELECT JSON_ARRAY(DATABASE(), @@server_uuid, CAST(EXISTS(' +
      'SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND BINARY table_name NOT IN (' +
      tracked +
      ') ' +
      'UNION ALL SELECT 1 FROM information_schema.routines WHERE routine_schema = DATABASE() ' +
      'UNION ALL SELECT 1 FROM information_schema.events WHERE event_schema = DATABASE() ' +
      'UNION ALL SELECT 1 FROM information_schema.triggers WHERE trigger_schema = DATABASE()) AS UNSIGNED));',
    name
  );
  const [database, uuid, populated] = JSON.parse(raw);
  const last = await scope.snapshot();
  if (database !== name || uuid !== first.uuid || uuid !== last.uuid || ![0, 1].includes(populated))
    throw new Error(unsafeHistory);
  if (first.cursor !== last.cursor) throw new Error(changed);
  return { id: databaseKey(uuid, name), cursor: last.cursor, populated: populated === 1 };
}

export function reviewedHistory(state, migrations, adapter, allowGaps = false) {
  if (state.status === 'history-missing') return { applied: 0, pending: migrations, recorded: [] };
  if (!['recorded', 'pending'].includes(state.status) || state.items?.length !== migrations.length)
    throw new Error(unsafeHistory);
  const appliedState = adapter === 'flyway' ? 'applied' : 'recorded';
  const pending = [];
  const recorded = [];
  let applied = 0,
    gap = false;
  for (const [index, migration] of migrations.entries()) {
    const { state: status } = state.items[index];
    const repeatable = migration.kind === 'repeatable';
    if (status === 'pending' || (repeatable && status === 'outdated')) {
      pending.push(migration);
      if (status === 'outdated') applied++;
      if (!repeatable) gap = true;
    } else if (
      (status === appliedState || (migration.javaClass && status === 'recorded')) &&
      (!gap || repeatable || allowGaps)
    ) {
      applied++;
      recorded.push(migration);
    } else throw new Error(unsafeHistory);
  }
  return { applied, pending, recorded };
}

export async function rollbackOrder(session, target, history, migrations, applied, folder, allowGaps = false) {
  const mysql = target.engine === 'mysql';
  const table = mysql ? '`' + history.table + '`' : '"' + history.schema + '"."' + history.table + '"';
  const rows = mysql
    ? (
        await session.query(
          `START TRANSACTION READ ONLY;
    SELECT JSON_ARRAY(id, author, filename, orderexecuted, CAST(dateexecuted AS CHAR), tag)
    FROM ${table} ORDER BY dateexecuted, orderexecuted LIMIT ${applied + 1}; COMMIT;`,
          target.name
        )
      )
        .split(/\r?\n/)
        .filter(Boolean)
        .map(line => JSON.parse(line))
    : JSON.parse(
        await session.query(
          `BEGIN READ ONLY; SET LOCAL search_path = pg_catalog;
    SELECT coalesce(jsonb_agg(jsonb_build_array(id, author, filename, orderexecuted, dateexecuted::text, tag)
      ORDER BY dateexecuted, orderexecuted), '[]')
    FROM (SELECT id, author, filename, dateexecuted, orderexecuted, tag FROM ONLY ${table}
      ORDER BY dateexecuted, orderexecuted LIMIT ${applied + 1}) history; COMMIT;`,
          target.name
        )
      );
  const known = new Set(migrations.map(item => liquibaseIdentity(item, folder)));
  if (
    !Array.isArray(rows) ||
    rows.length !== applied ||
    rows.some(([id, author, file, order, date, tag], index) => {
      const migration = migrations[index];
      const matches = allowGaps
        ? known.delete([file, id, author].join('::'))
        : id === migration.id && author === migration.author && file === migration.file.slice(folder.length);
      return (
        !matches ||
        !Number.isInteger(order) ||
        !date ||
        (tag !== null && typeof tag !== 'string') ||
        (index && date === rows[index - 1][4] && order === rows[index - 1][3])
      );
    })
  )
    throw new Error(unsafeHistory);
  return rows;
}

export function liquibaseInvocation({
  credentials,
  jdbc,
  history,
  entrypoint,
  command,
  count,
  tag,
  mysql,
  filters,
  readOnly = false
}) {
  const readOnlyOption = mysql
    ? '&sessionVariables=transaction_read_only=1'
    : '&options=-c%20default_transaction_read_only%3Don';
  const url = readOnly ? jdbc + readOnlyOption : jdbc;
  return {
    env: {
      LIQUIBASE_COMMAND_URL: url,
      LIQUIBASE_COMMAND_USERNAME: credentials.user,
      LIQUIBASE_COMMAND_PASSWORD: credentials.password
    },
    args: [
      '--secure-parsing=true',
      '--search-path=/stackforge',
      '--database-changelog-table-name=' + history.table,
      command,
      '--changelog-file=' + entrypoint,
      ...(mysql
        ? ['--driver=org.mariadb.jdbc.Driver']
        : ['--default-schema-name=' + history.schema, '--liquibase-schema-name=' + history.schema]),
      ...(tag ? ['--tag=' + tag] : count ? ['--count=' + count] : []),
      ...filters.args
    ]
  };
}

export function flywayInvocation({ jdbc, credentials, history, source, mysql, flywayTarget, revision }) {
  return {
    env: { FLYWAY_URL: jdbc, FLYWAY_USER: credentials.user, FLYWAY_PASSWORD: credentials.password },
    args: [
      '-locations=filesystem:/stackforge' +
        (source.compiled ? ',' + source.compiled.locations.map(path => 'classpath:' + path).join(',') : ''),
      ...(source.compiled
        ? [
            '-jarDirs=/stackforge/java',
            ...(source.compiled.callbacks.length ? ['-callbacks=' + source.compiled.callbacks.join(',')] : [])
          ]
        : []),
      '-defaultSchema=' + history.schema,
      '-table=' + history.table,
      '-baselineOnMigrate=false',
      '-validateOnMigrate=true',
      '-group=' + !mysql,
      '-cleanDisabled=true',
      '-placeholderReplacement=false',
      ...(mysql ? ['-driver=org.mariadb.jdbc.Driver'] : []),
      ...(flywayTarget ? ['-target=' + revision] : []),
      'migrate'
    ]
  };
}

export function rollbackSql(output, ranges, folder, tag) {
  const header = tag
    ? /^--[ \t]*rollback to '([^\r\n]+)' Script[ \t]*\r?$/im
    : /^--[ \t]+Rollback \d+ Change\(s\) Script[ \t]*\r?$/m;
  const script = header.exec(output);
  const rows = [...output.matchAll(/^--[ \t]+Rolling Back ChangeSet:[ \t]+([^\r\n]+)/gm)].map(item =>
    item[1].trimEnd()
  );
  const range = ranges.find(
    items =>
      items.length === rows.length &&
      items.every(
        (item, index) => [item.file.slice(folder.length), item.id, item.author].join('::') === rows[index]
      )
  );
  if (!script || (tag && script[1] !== tag) || output.length > 256 * 1024 || !range) throw new Error(badRollback);
  const sql = output
    .slice(script.index)
    .replace(/^--[ \t]+(?:Ran at|Against):[^\r\n]*\r?\n/gm, '')
    .trim();
  return { sql, range };
}
