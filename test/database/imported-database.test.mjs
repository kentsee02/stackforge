import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { transferDatabase } from '../../src/database/backup/docker-transfer.mjs';
import { clearImportedComposeCache, hasImportedCompose } from '../../src/database/docker/imported-database.mjs';
import { ProjectOperations } from '../../src/projects/project-operations.mjs';
import { createApp } from '../../src/http/server.mjs';

test('imported Compose controls verify the container and dedicated volume before any mutation or database transfer', async t => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-compose-')));
  const root = join(workspace, 'imported');
  await mkdir(root);
  const composeFile = join(root, 'docker-compose.yml');
  await writeFile(composeFile, 'services: {}');
  const model = {
    name: 'example',
    services: {
      postgres: {
        image: 'postgres:17',
        volumes: [{ type: 'volume', source: 'data', target: '/var/lib/postgresql/data' }],
        environment: { POSTGRES_PASSWORD: 'test$$literal' },
        depends_on: { web: { condition: 'service_started' } }
      },
      web: { image: 'nginx' }
    },
    volumes: { data: { name: 'example_data' } }
  };
  const id = 'a'.repeat(64),
    foreign = 'b'.repeat(64);
  const dump = Buffer.from('PGDMPfixture');
  const labels = {
    'com.docker.compose.project': 'example',
    'com.docker.compose.service': 'postgres',
    'com.docker.compose.project.working_dir': root,
    'com.docker.compose.project.config_files': composeFile
  };
  let owner,
    state = 'exited',
    container = true,
    volume = true,
    shared = false,
    volumeDriver = 'local',
    sqlReady = false;
  let entrypoint = ['docker-entrypoint.sh'];
  let secretFile = false,
    secretUnavailable = false;
  const mutations = [];
  const docker = async (name, args, options) => {
    assert.equal(name, 'docker');
    if (args.includes('config')) {
      assert.equal(args[args.indexOf('-f') + 1], composeFile);
      return JSON.stringify(model);
    }
    if (args[0] === 'ps')
      return args.at(-1).startsWith('volume=') && shared ? `${id}\n${foreign}` : container ? id : '';
    if (args.includes('{{json .Config.Env}}'))
      return secretFile
        ? '["POSTGRES_PASSWORD_FILE=/run/secrets/db_password"]'
        : '["POSTGRES_PASSWORD=import-secret-canary"]';
    if (args.some(arg => arg.includes('.Config.Entrypoint')))
      return [
        entrypoint,
        ['postgres'],
        null,
        false,
        null,
        null,
        null,
        'default',
        '',
        '',
        [],
        null,
        'runc',
        null,
        null,
        null
      ]
        .map(value => JSON.stringify(value))
        .join('\t');
    if (args[0] === 'inspect')
      return [
        id,
        JSON.stringify(labels),
        '"postgres:17"',
        JSON.stringify({ Status: state }),
        JSON.stringify([
          { Type: 'volume', Name: 'example_data', Destination: '/var/lib/postgresql/data', RW: true }
        ]),
        'null'
      ].join('\t');
    if (args[0] === 'volume' && args[1] === 'ls') return volume ? 'example_data\n' : '';
    if (args[0] === 'volume' && args[1] === 'inspect')
      return [
        JSON.stringify(volumeDriver),
        '{}',
        JSON.stringify({
          'com.docker.compose.project': 'example',
          'com.docker.compose.volume': 'data',
          ...(owner && { 'io.stackforge.imported-compose-id': owner })
        })
      ].join('\t');
    if (args[0] === 'volume' && args[1] === 'create') {
      mutations.push(args);
      owner = args.find(arg => arg.startsWith('io.stackforge.imported-compose-id=')).split('=')[1];
      volume = true;
      return 'example_data';
    }
    if (args[0] === 'compose' && args.includes('up')) {
      mutations.push(args);
      assert.equal(args[args.indexOf('-f') + 1], '-');
      assert.ok(args.includes('--no-recreate'));
      const pinned = JSON.parse(options.input);
      assert.deepEqual(Object.keys(pinned.services), ['postgres']);
      assert.equal(pinned.services.postgres.depends_on, undefined);
      assert.equal(pinned.services.postgres.environment.POSTGRES_PASSWORD, 'test$$literal');
      assert.deepEqual(pinned.volumes.data, { external: true, name: 'example_data' });
      labels['io.stackforge.imported-compose-id'] =
        pinned.services.postgres.labels['io.stackforge.imported-compose-id'];
      labels['com.docker.compose.project.config_files'] = '-';
      container = true;
      state = 'running';
      return;
    }
    if (args[0] === 'container') {
      assert.equal(args.at(-1), id);
      mutations.push(args);
      state = args[1] === 'start' ? 'running' : 'exited';
      return;
    }
    if (args[0] === 'logs') {
      assert.equal(args.at(-1), id);
      options.log('postgres is ready\nimport-secret-canary\npassword="unknown secret"');
      return;
    }
    if (args[0] === 'exec') {
      assert.ok(args.includes(id));
      if (args.at(-1) === '/run/secrets/db_password') {
        if (secretUnavailable) throw new Error('failed with import-secret-canary');
        return Buffer.from('import-secret-canary\n');
      }
      const script = args[args.indexOf('-c') + 1];
      assert.match(script, /unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS/);
      assert.match(script, /--host="\$socket" --port="\$port"/);
      if (args.at(-1).includes('pg_dump')) return dump;
      if (args.includes('stackforge')) {
        assert.match(args.at(-1), /pg_largeobject_metadata/);
        return 't';
      }
      if (script.includes('SELECT 1')) return sqlReady ? '1' : '';
      assert.deepEqual(options.input, dump);
      mutations.push(args);
      return;
    }
    assert.fail(args.join(' '));
  };

  const app = createApp({
    stateDir: join(workspace, 'state', 'jobs'),
    operations: new ProjectOperations({ command: docker })
  }).listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    await app.shutdownTasks();
    await new Promise(done => app.close(done));
    await rm(workspace, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + app.address().port;
  const { token } = await (await fetch(base + '/api/state')).json();
  const post = (path, body = {}, extra = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-StackForge-Token': token,
        ...extra
      },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body)
    });
  const imported = await (await post('/api/projects/import', { path: root })).json();
  assert.equal(imported.hasComposeDatabase, true);
  const route = '/api/projects/' + imported.id;
  const get = path => fetch(base + route + path);
  const task = async (action, body) => {
    assert.equal((await post(route + '/database-' + action, body)).status, 202);
    for (let i = 0; i < 80; i++) {
      const { projects } = await (await fetch(base + '/api/projects?logs=' + imported.id)).json();
      const current = projects[0].databaseTask;
      if (['succeeded', 'failed'].includes(current?.status)) return current;
      await delay(20);
    }
    assert.fail('Database task did not finish');
  };
  assert.deepEqual(await (await get('/database')).json(), { engine: 'postgres', status: 'stopped' });
  entrypoint = ['sh'];
  assert.match((await task('start')).error, /custom commands, hooks/);
  assert.deepEqual(mutations, []);
  entrypoint = ['docker-entrypoint.sh'];
  assert.equal((await task('start')).status, 'succeeded');
  assert.deepEqual(await (await get('/database')).json(), { engine: 'postgres', status: 'starting' });
  sqlReady = true;
  assert.deepEqual(await (await get('/database?logs=1')).json(), {
    engine: 'postgres',
    status: 'running',
    log: 'postgres is ready\n[redacted]\npassword=[redacted]'
  });
  secretFile = true;
  assert.deepEqual(await (await get('/database?logs=1')).json(), {
    engine: 'postgres',
    status: 'running',
    log: 'postgres is ready\n[redacted]\npassword=[redacted]'
  });
  secretUnavailable = true;
  const hiddenLogs = await get('/database?logs=1');
  assert.equal(hiddenLogs.status, 409);
  assert.deepEqual(await hiddenLogs.json(), { error: 'Could not verify database log redaction.' });
  secretFile = false;
  assert.deepEqual(Buffer.from(await (await post(route + '/database-backup')).arrayBuffer()), dump);
  const restoreHeaders = {
    'Content-Type': 'application/octet-stream',
    'X-StackForge-Confirm-Name': imported.name
  };
  const legacyRestore = await post(route + '/database-restore', dump, restoreHeaders);
  assert.equal(legacyRestore.status, 409);
  assert.match((await legacyRestore.json()).error, /Preview a verified/);

  const before = mutations.length;
  shared = true;
  assert.equal((await post(route + '/database-backup')).status, 409);
  assert.equal((await task('stop')).status, 'failed');
  shared = false;
  volumeDriver = 'nfs';
  assert.equal((await get('/database')).status, 409);
  volumeDriver = 'local';
  labels['com.docker.compose.project.working_dir'] = workspace;
  assert.equal((await get('/database?logs=1')).status, 409);
  labels['com.docker.compose.project.working_dir'] = root;
  model.volumes.data.external = true;
  assert.equal((await task('stop')).status, 'failed');
  delete model.volumes.data.external;
  container = false;
  assert.equal((await task('start')).status, 'failed');
  assert.equal(mutations.length, before);

  volume = false;
  const spec = model.services.postgres;
  for (const [key, value] of Object.entries({
    entrypoint: ['sh'],
    command: ['sh'],
    post_start: [{ command: 'true' }],
    pre_start: [{ command: 'true' }],
    pre_stop: [{ command: 'true' }],
    healthcheck: { test: ['CMD-SHELL', 'pg_isready; true'] },
    environment: { POSTGRES_INITDB_ARGS: '$(true)' }
  })) {
    const previous = spec[key];
    spec[key] = value;
    assert.match((await task('start')).error, /custom commands, hooks/);
    if (previous === undefined) delete spec[key];
    else spec[key] = previous;
  }
  assert.equal(mutations.length, before);
  assert.equal((await task('start')).status, 'succeeded');
  assert.equal((await task('stop')).status, 'succeeded');
  assert.deepEqual(mutations.at(-1), ['container', 'stop', id]);
  model.services.mysql = {
    image: 'mysql:8.4',
    volumes: [{ type: 'volume', source: 'other', target: '/var/lib/mysql' }]
  };
  model.volumes.other = { name: 'example_other' };
  await writeFile(composeFile, JSON.stringify(model));
  const { services } = await (await get('/database')).json();
  assert.deepEqual(services.map(item => item.name).sort(), ['mysql', 'postgres']);
  const postgres = services.find(item => item.name === 'postgres').id;
  assert.equal((await get('/database?binding=' + postgres)).status, 200);
  assert.equal((await task('start')).status, 'failed');
  assert.equal((await task('start', { bindingId: postgres })).status, 'succeeded');
  assert.equal((await task('stop', { bindingId: postgres })).status, 'succeeded');
  await app.shutdownTasks();
  const audit = await readFile(join(workspace, 'state', 'database-operations.jsonl'), 'utf8');
  assert.doesNotMatch(
    audit,
    /import-secret-canary|test\$\$literal|POSTGRES_PASSWORD|custom commands|PGDMPfixture/
  );
  const records = audit
    .trim()
    .split(/\r?\n/)
    .map(line => JSON.parse(line));
  assert.ok(records.some(record => record.action === 'database-start' && record.status === 'failed'));
  assert.ok(records.some(record => record.action === 'database-backup' && record.status === 'succeeded'));
  assert.ok(records.some(record => record.action === 'database-stop' && record.status === 'succeeded'));
  for (const record of records) {
    assert.equal(record.projectId, imported.id);
    assert.deepEqual(Object.keys(record).sort(), [
      'action',
      'finishedAt',
      'id',
      'projectId',
      'startedAt',
      'status'
    ]);
  }
  await rename(root, root + '-old');
  await mkdir(root);
  await writeFile(composeFile, 'services: {}');
  assert.equal((await get('/database')).status, 409);
});

test('MySQL dump includes routines and events and rebinds their definers without changing SQL data', async () => {
  const dump = Buffer.from(
    [
      '-- MySQL dump 10.13',
      "INSERT INTO messages VALUES ('literal DEFINER=`root`@`localhost`', '你好');",
      'CREATE DEFINER=`root`@`localhost` PROCEDURE `p`() SELECT 1;',
      'CREATE DEFINER=`root`@`localhost` FUNCTION `f`() RETURNS INT DETERMINISTIC RETURN 1;',
      '/*!50117 DEFINER=`root`@`localhost`*/ /*!50106 EVENT `e` ON SCHEDULE EVERY 1 DAY DO SELECT 1 */;',
      '/*!50013 DEFINER=`root`@`localhost` SQL SECURITY DEFINER */'
    ].join('\n')
  );
  const calls = [];
  const command = async (_name, args, options) => {
    calls.push({ args, options });
    assert.match(
      args[args.indexOf('-c') + 1],
      /--no-defaults --no-login-paths --protocol=SOCKET --socket="\$socket"/u
    );
    if (args.at(-1).includes('skip_networking')) return '1';
    if (args.at(-1).includes('mysqldump')) return dump;
    if (args.at(-1).includes('SHOW GRANTS'))
      return 'STACKFORGE_SCOPE:0\tapp\nGRANT USAGE ON *.* TO `app`@`%`\nGRANT ALL PRIVILEGES ON `app`.* TO `app`@`%`';
    if (args.includes('stackforge')) return '1';
  };
  const input = { engine: 'mysql', project: 'demo', container: 'id', config: {}, command };
  const { data } = await transferDatabase(input);
  assert.match(calls[1].args.at(-1), /--routines --events --triggers --user=root/);
  assert.match(calls[1].args.at(-1), /MYSQL_ROOT_PASSWORD_FILE/);
  const text = data.toString();
  assert.match(text, /literal DEFINER=`root`@`localhost`', '你好'/);
  assert.match(text, /CREATE\s+PROCEDURE/);
  assert.match(text, /CREATE\s+FUNCTION/);
  assert.match(text, /EVENT `e`/);
  assert.match(text, /SQL SECURITY DEFINER/);
  assert.doesNotMatch(text, /CREATE DEFINER|50013 DEFINER|50117 DEFINER/);
  await transferDatabase({ ...input, file: dump });
  assert.match(calls[3].args.join(' '), /information_schema\.routines/);
  assert.match(calls[4].args.at(-1), /SHOW GRANTS/);
  assert.match(calls[5].args.at(-1), /--user="\$MYSQL_USER"/);
  assert.deepEqual(calls[5].options.input, data);
});

test('MySQL restore accepts exact database grants and rejects roles, wildcards and broader privileges', async () => {
  const usage = 'GRANT USAGE ON *.* TO `app`@`%`';
  const target = 'GRANT ALL PRIVILEGES ON `my_app`.* TO `app`@`%`';
  const escaped = target.replace('my_app', 'my\\_app');
  const file = Buffer.from('-- MySQL dump fixture');
  let writes = 0;
  let mode = 0;
  let grants;
  const command = async (_name, args, options) => {
    if (options.input) {
      writes++;
      return;
    }
    if (args.at(-1).includes('SHOW GRANTS'))
      return [`STACKFORGE_SCOPE:${mode}\tmy_app`, usage, ...grants].join('\n');
    return '1';
  };
  const restore = () =>
    transferDatabase({ engine: 'mysql', project: 'demo', container: 'id', config: {}, command, file });
  for (grants of [
    [target],
    [escaped, 'GRANT INSERT ON `other`.`data` TO `app`@`%`'],
    [escaped, 'GRANT SELECT ON *.* TO `app`@`%`'],
    [escaped, 'GRANT `admin`@`%` TO `app`@`%`'],
    [escaped + ' WITH GRANT OPTION'],
    []
  ]) {
    await assert.rejects(restore(), /grants restricted to the target database/);
  }
  assert.equal(writes, 0);
  grants = [escaped];
  await restore();
  mode = 1;
  grants = [target];
  await restore();
  assert.equal(writes, 2);
});

test('hasImportedCompose caches directory checks and invalidates on compose file additions, deletions, or non-file replacements', async t => {
  clearImportedComposeCache();
  const root = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-compose-cache-')));
  t.after(async () => {
    clearImportedComposeCache();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const project = { id: 'p1', unmanaged: true, path: root };
  assert.equal(await hasImportedCompose({ id: 'p2', unmanaged: false, path: root }), false);
  assert.equal(await hasImportedCompose(project), false);

  const composeFile = join(root, 'compose.yaml');
  await writeFile(composeFile, 'services: {}\n');
  assert.equal(await hasImportedCompose(project), true);
  assert.equal(await hasImportedCompose(project), true);

  await rm(composeFile);
  assert.equal(await hasImportedCompose(project), false);

  await mkdir(composeFile);
  assert.equal(await hasImportedCompose(project), false);
  await rm(composeFile, { recursive: true });

  const outside = join(root, 'elsewhere.yaml');
  await writeFile(outside, 'services: {}\n');
  let linked = true;
  try {
    await symlink(outside, composeFile);
  } catch (error) {
    if (['EPERM', 'ENOTSUP'].includes(error.code)) linked = false;
    else throw error;
  }
  if (linked) assert.equal(await hasImportedCompose(project), false);
});

test('transferDatabase retries once after a transient PostgreSQL SQL readiness failure', async () => {
  let probes = 0;
  let alwaysFail = false;
  const dump = Buffer.from('PGDMP-fixture');
  const command = async (_name, args, options = {}) => {
    const script = args.at(-1);
    if (script.includes('SELECT 1')) {
      assert.equal(options.timeout, 8000);
      probes++;
      if (alwaysFail || probes === 1) throw new Error('timed out');
      return '1\n';
    }
    if (script.includes('pg_dump')) return dump;
    assert.fail('Unexpected command: ' + script);
  };

  const result = await transferDatabase({
    engine: 'postgres',
    project: 'demo',
    container: 'cid',
    config: {},
    command
  });
  assert.equal(probes, 2);
  assert.deepEqual(result.data, dump);

  probes = 0;
  alwaysFail = true;
  await assert.rejects(
    transferDatabase({ engine: 'postgres', project: 'demo', container: 'cid', config: {}, command }),
    /SQL is not ready/
  );
  assert.equal(probes, 2);
});
