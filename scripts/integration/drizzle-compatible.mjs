import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../../src/http/server.mjs';
import { npm, run } from '../../src/platform/process.mjs';

const dialect = process.argv[2];
assert.ok(['cockroach', 'singlestore'].includes(dialect));
const pg = dialect === 'cockroach';
const enginePort = pg ? 26257 : 3306;
const image = pg
  ? 'cockroachdb/cockroach:v25.4.21-noble'
  : 'ghcr.io/singlestore-labs/singlestoredb-dev:0.2.86@sha256:7ef945c3bf93e6b50b17cd8f5fbfa6f304f55ef04f45ccf408bbf051430a9457';
const key = 'sf-drizzle-' + randomBytes(8).toString('hex');
const database = 'reviewed_catalog';
const recovered = 'recovered_catalog';
const password = randomBytes(24).toString('hex');
const readerPassword = randomBytes(24).toString('hex');
const temp = await realpath(tmpdir());
const root = await realpath(await mkdtemp(join(temp, 'sf-drizzle-dialect-')));
assert.equal(dirname(root), temp);
const ca = join(root, 'cockroach-ca.crt');
const certDir = '/stackforge-certs';
const docker = (args, options = {}) => run('docker', args, { stdoutOnly: true, timeout: 60000, ...options });
let volume, container, app, port;

function query(sql, catalog = pg ? 'defaultdb' : '', user = 'root', secret = password) {
  if (pg && user === 'root')
    return docker(
      [
        'exec',
        '-i',
        container,
        '/cockroach/cockroach',
        'sql',
        '--host=localhost',
        '--certs-dir=' + certDir,
        '--database=' + catalog,
        '--format=tsv'
      ],
      { input: Buffer.from(sql + '\n'), timeout: 120000 }
    );
  const program = pg ? 'psql' : 'mysql';
  const args = pg
    ? ['-XAtw', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(port), '-U', user, '-d', catalog]
    : [
        '--no-defaults',
        '--protocol=TCP',
        '--batch',
        '--skip-column-names',
        '--host=127.0.0.1',
        '--port=' + port,
        '--user=' + user,
        ...(catalog ? ['--database=' + catalog] : [])
      ];
  return run(program, args, {
    input: Buffer.from(sql + '\n'),
    env: {
      ...process.env,
      ...(pg ? { PGPASSWORD: secret, PGSSLMODE: 'verify-full', PGSSLROOTCERT: ca } : { MYSQL_PWD: secret })
    },
    timeout: 120000,
    stdoutOnly: true
  });
}

try {
  const launch = ['run', '-d', '--name', key, '--publish', '127.0.0.1::' + enginePort];
  if (pg) {
    volume = (await docker(['volume', 'create', key + '-certs'])).trim();
    assert.equal(volume, key + '-certs');
    const mount = ['--mount', 'type=volume,source=' + volume + ',target=' + certDir];
    const caKey = '--ca-key=' + certDir + '/ca.key';
    const certs = '--certs-dir=' + certDir;
    for (const command of [['create-ca'], ['create-node', 'localhost', '127.0.0.1'], ['create-client', 'root']]) {
      await docker(['run', '--rm', ...mount, image, 'cert', ...command, caKey, certs], { timeout: 180000 });
    }
    container = (
      await docker(
        [
          ...launch,
          ...mount,
          image,
          'start-single-node',
          certs,
          '--store=/cockroach/cockroach-data',
          '--listen-addr=:26257',
          '--advertise-addr=localhost:26257',
          '--http-addr=127.0.0.1:8080',
          '--external-io-dir=/cockroach/cockroach-data/extern'
        ],
        { timeout: 180000 }
      )
    ).trim();
    await docker(['cp', container + ':' + certDir + '/ca.crt', ca]);
  } else {
    container = (
      await docker([...launch, '--env', 'ROOT_PASSWORD', '--env', 'ENABLE_STUDIO=0', image], {
        env: { ...process.env, ROOT_PASSWORD: password },
        timeout: 240000
      })
    ).trim();
  }
  assert.match(container, /^[a-f0-9]{64}$/);
  port = Number(/^127\.0\.0\.1:(\d+)\s*$/.exec(await docker(['port', container, enginePort + '/tcp']))?.[1]);
  assert.ok(port > 0);
  for (let attempt = 0; ; attempt++) {
    try {
      await query('SELECT 1;');
      break;
    } catch (error) {
      if (attempt >= 50) throw error;
      await delay(750);
    }
  }
  await query(`CREATE DATABASE ${database};`);
  if (pg)
    await query(
      `ALTER USER root WITH PASSWORD '${password}'; CREATE USER sf_reader WITH PASSWORD '${readerPassword}';`
    );
  else
    await query(
      `CREATE USER 'sf_reader'@'%' IDENTIFIED BY '${readerPassword}'; GRANT SELECT ON ${database}.* TO 'sf_reader'@'%';`
    );

  const project = join(root, 'project');
  await mkdir(project);
  await writeFile(
    join(project, 'package.json'),
    JSON.stringify({
      type: 'module',
      devDependencies: { 'drizzle-kit': '1.0.0-rc.6' },
      dependencies: { 'drizzle-orm': '1.0.0-rc.6', ...(pg ? { pg: '8.16.3' } : { mysql2: '3.15.3' }) }
    })
  );
  await writeFile(
    join(project, 'drizzle.config.ts'),
    `export default { dialect: '${dialect}', schema: './schema.ts', out: './drizzle',
    dbCredentials: { url: process.env.DATABASE_URL! } };`
  );
  const table = pg ? 'cockroachTable' : 'singlestoreTable';
  const integer = pg ? 'int4' : 'int';
  const schema = pg ? 'cockroach-core' : 'singlestore-core';
  await writeFile(
    join(project, 'schema.ts'),
    `import { ${table}, ${integer} } from 'drizzle-orm/${schema}';
    export const items = ${table}('fixture_items', { id: ${integer}().primaryKey() });`
  );
  await npm(['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: project, timeout: 120000 });
  const url = (catalog, user, secret) =>
    `${pg ? 'postgresql' : 'mysql'}://${user}:${secret}@127.0.0.1:${port}/${catalog}${pg ? '?sslmode=verify-full' : ''}`;
  const kit = (command, args, connection = url(database, 'root', password)) =>
    run(process.execPath, [join(project, 'node_modules/drizzle-kit/bin.js'), command, ...args], {
      cwd: project,
      env: { ...process.env, CI: 'true', DATABASE_URL: connection, ...(pg && { NODE_EXTRA_CA_CERTS: ca }) },
      timeout: 90000,
      log: line =>
        process.stdout.write(line.replaceAll(password, '[redacted]').replaceAll(readerPassword, '[redacted]'))
    });
  await kit('generate', ['--name=create_fixture_items']);
  const driver = pg ? 'cockroach' : 'singlestore';
  await writeFile(
    join(project, 'migrate.mjs'),
    `import { drizzle } from 'drizzle-orm/${driver}';
    import { migrate } from 'drizzle-orm/${driver}/migrator';
    const db = drizzle(process.env.DATABASE_URL);
    try { await migrate(db, { migrationsFolder: './drizzle' }); }
    finally { await db.$client.end(); }`
  );
  await run(process.execPath, ['migrate.mjs'], {
    cwd: project,
    timeout: 120000,
    env: { ...process.env, DATABASE_URL: url(database, 'root', password), ...(pg && { NODE_EXTRA_CA_CERTS: ca }) }
  });
  await query('INSERT INTO fixture_items VALUES (721);', database);
  if (pg)
    await query(
      `REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT CONNECT ON DATABASE ${database} TO sf_reader;
    GRANT USAGE ON SCHEMA drizzle TO sf_reader; GRANT SELECT ON TABLE drizzle.__drizzle_migrations TO sf_reader;`,
      database
    );
  await assert.rejects(
    query('CREATE TABLE denied (id int);', database, 'sf_reader', readerPassword),
    /permission|denied|does not have.*privilege/i
  );

  app = createApp({
    stateDir: false,
    localDatabase: {
      command(program, args, options) {
        assert.equal(program, pg ? 'psql' : 'mysql');
        assert.ok(!args.some(arg => arg.includes(readerPassword)));
        return run(program, args, { ...options, env: { ...options.env, ...(pg && { PGSSLROOTCERT: ca }) } });
      }
    }
  }).listen(0, '127.0.0.1');
  await once(app, 'listening');
  const origin = 'http://127.0.0.1:' + app.address().port;
  const { token } = await fetch(origin + '/api/state').then(response => response.json());
  async function api(path, body, status = 200) {
    const response = await fetch(
      origin + '/api/projects/' + path,
      body === undefined
        ? undefined
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-StackForge-Token': token },
            body: JSON.stringify(body)
          }
    );
    const result = await response.json();
    assert.equal(response.status, status, result.error);
    assert.equal(JSON.stringify(result).includes(readerPassword), false);
    return result;
  }
  const connect = (name, secret = readerPassword) =>
    writeFile(join(project, '.env'), 'DATABASE_URL=' + url(name, 'sf_reader', secret) + '\n');
  await connect(database);
  const { id } = await api('import', { path: project }, 201);
  const discovery = await api(id + '/database-discovery');
  const requirementId = discovery.requirements.find(
    item => item.migrationAdapter === 'drizzle' && item.variant === dialect
  ).id;
  const preview = () => api(id + '/database-drizzle-preview', { requirementId });
  const current = await preview();
  if (pg && current.status !== 'current') {
    const details = await query(
      'SHOW COLUMNS FROM drizzle.__drizzle_migrations; SELECT id, created_at, hash, name FROM drizzle.__drizzle_migrations;',
      database,
      'sf_reader',
      readerPassword
    );
    console.error(details);
  }
  assert.equal(current.status, 'current', JSON.stringify(current));
  assert.equal(current.planId, undefined);
  await connect(database, 'incorrect');
  assert.equal((await preview()).status, 'authentication');
  await connect(database);

  if (pg) {
    await query(`BACKUP DATABASE ${database} INTO 'nodelocal://1/drizzle-fixture';`);
    await query(
      `RESTORE DATABASE ${database} FROM LATEST IN 'nodelocal://1/drizzle-fixture' WITH new_db_name = '${recovered}';`
    );
    await query(
      `GRANT CONNECT ON DATABASE ${recovered} TO sf_reader;
      GRANT USAGE ON SCHEMA drizzle TO sf_reader; GRANT SELECT ON TABLE drizzle.__drizzle_migrations TO sf_reader;`,
      recovered
    );
  } else {
    // Distributed backups require SingleStore Enterprise. Exercise logical recovery of schema, history and data on the Dev Image.
    const dump = await run(
      'mysqldump',
      [
        '--no-defaults',
        '--protocol=TCP',
        '--host=127.0.0.1',
        '--port=' + port,
        '--user=root',
        '--no-tablespaces',
        '--column-statistics=0',
        '--set-gtid-purged=OFF',
        '--skip-lock-tables',
        '--skip-add-locks',
        '--skip-disable-keys',
        '--skip-tz-utc',
        '--skip-triggers',
        database
      ],
      { env: { ...process.env, MYSQL_PWD: password }, timeout: 60000, stdoutOnly: true, stdoutLimit: 128 * 1024 }
    );
    assert.match(dump, /fixture_items/);
    assert.match(dump, /__drizzle_migrations/);
    await query(`CREATE DATABASE ${recovered};`);
    await query(dump, recovered);
    await query(`GRANT SELECT ON ${recovered}.* TO 'sf_reader'@'%';`);
  }
  await connect(recovered);
  const restored = await preview();
  assert.equal(restored.target.name, recovered);
  assert.equal(restored.status, 'current', JSON.stringify(restored));
  assert.match(await query('SELECT id FROM fixture_items;', recovered), /721/);
  console.log(
    'Verified official ' +
      dialect +
      ' Drizzle generation and migration, scoped history reading, and recovery to a separate catalog.'
  );
} catch (error) {
  if (/^[a-f\d]{64}$/.test(container ?? '')) {
    const log = await docker(['logs', '--tail', '25', container], { stdoutOnly: false }).catch(() => '');
    console.error(log.replaceAll(password, '[redacted]').replaceAll(readerPassword, '[redacted]'));
  }
  throw error;
} finally {
  if (app) {
    await app.shutdownTasks();
    await new Promise(resolve => app.close(resolve));
  }
  if (/^[a-f\d]{64}$/.test(container ?? '')) await docker(['rm', '-fv', container]);
  if (volume === key + '-certs') await docker(['volume', 'rm', volume]);
  await rm(root, { recursive: true, force: true });
}
