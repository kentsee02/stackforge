import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { discoverDatabases } from '../../src/database/discovery.mjs';
import { drizzleConfig } from '../../src/database/migrations/drizzle-config.mjs';
import { drizzleSqliteRebuild } from '../../src/database/migrations/drizzle-sqlite-rebuild.mjs';
import { previewDrizzle } from '../../src/database/migrations/drizzle-preview.mjs';
import { isTursoDatabaseHostname } from '../../src/database/migrations/drizzle-turso.mjs';
import { drizzleStatements } from '../../src/database/migrations/drizzle-sql.mjs';

const config = `import type { Config } from 'drizzle-kit';
export default {
  dialect: 'postgresql',
  schema: './lib/schema.ts',
  out: './lib/migrations',
  dbCredentials: { url: process.env.STACKFORGE_DRIZZLE_TEST_URL! }
} satisfies Config;`;

test('Turso hosted review accepts provider AWS regions and rejects unrelated hosts', () => {
  for (const host of ['portal.turso.io', 'portal.aws-ap-southeast-1.turso.io', 'portal.aws-us-east-2.turso.io']) {
    assert.equal(isTursoDatabaseHostname(host), true, host);
  }
  for (const host of [
    'turso.io',
    'portal.local.turso.io',
    'portal.aws-ap-southeast-1.turso.io.example.org',
    'portal.aws-ap-southeast-1.turso.io:443',
    '127.0.0.1',
    'https://portal.turso.io'
  ]) {
    assert.equal(isTursoDatabaseHostname(host), false, host);
  }
});

test('Drizzle execution recognizes schema additions and rejects other SQL batches', () => {
  const changes = `CREATE TABLE "team" (id integer PRIMARY KEY, label text DEFAULT 'a; delete');
    --> statement-breakpoint
    DO $$ BEGIN
      ALTER TABLE "member" ADD CONSTRAINT "team_ref" FOREIGN KEY (team_id) REFERENCES "team"(id) ON DELETE NO ACTION;
    EXCEPTION WHEN duplicate_object THEN null; END $$;
    CREATE UNIQUE INDEX "team_label" ON "team" (label);`;
  assert.equal(drizzleStatements(changes).length, 3);
  for (const sql of [
    'CREATE TABLE sample (id integer); DROP TABLE customer;',
    'ALTER TABLE customer ADD COLUMN a integer, DROP COLUMN b;',
    'CREATE TABLE sample (id) AS VALUES (1);',
    'DO $$ BEGIN DELETE FROM customer; END $$;',
    'CREATE INDEX CONCURRENTLY sample_idx ON sample(id);',
    '\\connect other\nCREATE TABLE sample (id integer);'
  ])
    assert.equal(drizzleStatements(sql), undefined);
});

test('Drizzle review accepts common transactional schema and data changes for a project-owned database', () => {
  const sql =
    'ALTER TABLE item RENAME COLUMN label TO title;\n' +
    'ALTER TABLE item ALTER COLUMN title SET NOT NULL;\n' +
    "UPDATE item SET title = 'unknown' WHERE title IS NULL;\n" +
    'ALTER TABLE item DROP COLUMN unused;\nCREATE VIEW active_items AS SELECT title FROM item;\nDROP INDEX obsolete_idx;';
  assert.equal(drizzleStatements(sql), undefined);
  assert.equal(drizzleStatements(sql, { expanded: true }).length, 6);
  for (const unsupported of [
    'ALTER TABLE item ADD COLUMN helper integer, DISABLE TRIGGER ALL;',
    'CREATE INDEX CONCURRENTLY item_idx ON item(id);',
    "COPY item FROM PROGRAM 'echo test';",
    'ALTER TABLE item ALTER COLUMN title SET DEFAULT 1; \\connect other',
    'DO $$ BEGIN DROP TABLE item; END $$;'
  ])
    assert.equal(drizzleStatements(unsupported, { expanded: true }), undefined);
});

test('Drizzle configuration accepts a static PostgreSQL target and rejects ambiguous targets', async () => {
  const detect = (source, files = ['drizzle.config.ts']) => drizzleConfig('.', files, async () => source);
  assert.deepEqual(await detect(config), {
    file: 'drizzle.config.ts',
    variable: 'STACKFORGE_DRIZZLE_TEST_URL',
    out: 'lib/migrations',
    historySchema: 'drizzle',
    historyTable: '__drizzle_migrations'
  });
  assert.equal((await detect(config.replace('postgresql', 'sqlite'))).engine, 'sqlite');
  assert.equal((await detect(config.replace('postgresql', 'turso'))).engine, 'turso');
  for (const dialect of ['cockroach', 'singlestore', 'mssql'])
    assert.equal((await detect(config.replace('postgresql', dialect))).engine, dialect);
  for (const input of [
    config.replace('./lib/migrations', '../outside'),
    config.replace('postgresql', 'unknown'),
    config.replace('out:', '...overrides, out:'),
    config.replace('out:', 'dialect: "postgresql", out:'),
    config.replace('out:', 'driver: "pglite", out:'),
    config.replace('out:', '__proto__: { driver: "pglite" }, out:'),
    config.replace('process.env.STACKFORGE_DRIZZLE_TEST_URL!', '{ variable: "STACKFORGE_DRIZZLE_TEST_URL" }'),
    config.replace('url:', 'url: getTarget(), unused:'),
    'runProjectCode();\n' + config
  ])
    assert.equal(await detect(input), undefined);
  assert.equal(await detect(config, ['drizzle.config.ts', 'drizzle.config.js']), undefined);
});

test('Drizzle SQLite permits only a matched table copy inside the foreign key controls', () => {
  const plan = [
    'PRAGMA foreign_keys=OFF;',
    'CREATE TABLE __new_notes (id integer, value text);',
    'INSERT INTO __new_notes (id, value) SELECT id, value FROM notes;',
    'DROP TABLE notes;',
    'ALTER TABLE __new_notes RENAME TO notes;',
    'PRAGMA foreign_keys=ON;'
  ];
  const batches = statements => drizzleSqliteRebuild(statements.join('--> statement-breakpoint\n'));
  assert.deepEqual(batches(plan)[2].count, ['notes', '__new_notes']);
  for (const changed of [
    plan.slice(0, -1),
    [...plan.slice(1, -1), plan[0], plan.at(-1)],
    [...plan.slice(0, 2), plan[2].replace('SELECT id, value', 'SELECT value, id'), ...plan.slice(3)],
    [...plan.slice(0, 3), 'DROP TABLE people;', ...plan.slice(4)],
    [...plan, "ATTACH DATABASE 'another.db' AS another;"]
  ])
    assert.equal(batches(changed), undefined);
});

test('Drizzle preview stops before connecting on missing or conflicting configuration and invalid journals', async t => {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-drizzle-preview-')));
  t.after(() => rm(path, { recursive: true, force: true }));
  const project = { id: randomUUID(), path, imported: true, unmanaged: true };
  const journal = join(path, 'lib/migrations/meta/_journal.json');
  const entries = [{ idx: 0, version: '7', when: 1726443359662, tag: '0000_create', breakpoints: true }];
  await mkdir(join(path, 'lib/migrations/meta'), { recursive: true });
  await writeFile(join(path, 'package.json'), JSON.stringify({ devDependencies: { 'drizzle-kit': '^0.31.1' } }));
  await writeFile(join(path, 'drizzle.config.ts'), config);
  const writeJournal = (version = '7') =>
    writeFile(journal, JSON.stringify({ version, dialect: 'postgresql', entries }));
  await writeJournal();
  await writeFile(join(path, 'lib/migrations/0000_create.sql'), 'CREATE TABLE test_private (id integer);');
  const { requirements } = await discoverDatabases(project);
  const requirement = requirements.find(item => item.migrationAdapter === 'drizzle');
  assert.equal(requirement.status, 'missing');
  const rejectCommand = async () => {
    assert.fail('A PostgreSQL client must not run for an unverified target.');
  };
  const inspect = () =>
    previewDrizzle({
      project,
      requirementId: requirement.id,
      resolveClient: rejectCommand,
      command: rejectCommand
    });
  assert.equal((await inspect()).status, 'configuration-needed');
  await writeFile(
    join(path, '.env'),
    'STACKFORGE_DRIZZLE_TEST_URL=postgresql://tester:secret-one@localhost/fixture\n'
  );
  await writeFile(
    join(path, '.env.local'),
    'STACKFORGE_DRIZZLE_TEST_URL=postgresql://tester:secret-two@localhost/fixture\n'
  );
  const ambiguous = await inspect();
  assert.equal(ambiguous.status, 'environment-conflict');
  assert.deepEqual(ambiguous.sources, ['.env', '.env.local']);
  assert.doesNotMatch(JSON.stringify(ambiguous), /secret-one|secret-two|CREATE TABLE/);
  await rm(join(path, '.env.local'));
  await writeFile(
    join(path, '.env'),
    'STACKFORGE_DRIZZLE_TEST_URL=postgresql://tester:secret-one@db.fixture.invalid/fixture\n'
  );
  assert.equal((await inspect()).status, 'remote-target');
  await writeJournal('8');
  assert.equal((await inspect()).status, 'files-unavailable');
  entries[0].tag = '../escape';
  await writeJournal();
  assert.equal((await inspect()).status, 'files-unavailable');
});
