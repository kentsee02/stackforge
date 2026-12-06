import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

function* schemaRows(database) {
  const filter = "FROM sqlite_schema WHERE name NOT LIKE 'sqlite!_%' ESCAPE '!'";
  const columns = 'SELECT type, name, tbl_name AS parent, sql';
  const statement = database.prepare(`${columns} ${filter} ORDER BY type, name`);
  if (typeof statement.iterate === 'function') {
    yield* statement.iterate();
    return;
  }

  // Node.js 22.12 lacks StatementSync.iterate. Keep reads bounded and ordered by
  // the same keys inside a single read transaction.
  const page = database.prepare(`${columns}, CAST(rowid AS TEXT) AS position ${filter}
    AND (? IS NULL OR (type, name, rowid) > (?, ?, CAST(? AS INTEGER)))
    ORDER BY type, name, rowid LIMIT 128`);
  let cursor = [null, null, null, null];
  for (;;) {
    const rows = page.all(...cursor);
    for (const { position, ...row } of rows) yield row;
    if (rows.length < 128) return;
    const { type, name, position } = rows.at(-1);
    cursor = [type, type, name, position];
  }
}

const [, , action, file, destination] = process.argv;
let database;
try {
  database = new DatabaseSync(file, { readOnly: action !== 'create', allowExtension: false });
  database.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1500;');
  if (action === 'create') database.exec('PRAGMA user_version=0;');
  if (action === 'snapshot') database.prepare('VACUUM INTO ?').run(destination);
  if (action === 'inspect' || action === 'verify') {
    database.exec('BEGIN');
    if (action === 'verify' && database.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok')
      throw new Error();
    const objects = [];
    let count = 0;
    const hash = createHash('sha256');
    for (const item of schemaRows(database)) {
      hash.update(JSON.stringify(item) + '\n');
      if (count++ < 256) objects.push({ type: item.type, name: item.name, parent: item.parent });
    }
    const version = database.prepare('SELECT sqlite_version() AS version').get().version;
    const pages = database.prepare('PRAGMA page_count').get().page_count;
    const pageSize = database.prepare('PRAGMA page_size').get().page_size;
    if (typeof pages !== 'number' || typeof pageSize !== 'number') throw new Error();
    const bytes = pageSize * pages;
    database.exec('COMMIT');
    process.stdout.write(
      JSON.stringify({
        version,
        objects,
        count,
        digest: hash.digest('hex'),
        limited: count > objects.length,
        bytes
      })
    );
  }
} catch (error) {
  process.stderr.write(/locked|busy/i.test(error.message) ? 'SQLITE_BUSY' : 'SQLITE_INVALID');
  process.exitCode = 1;
} finally {
  database?.close();
}
