import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../../src/http/server.mjs';
import { run } from '../../src/platform/process.mjs';

const binary = await realpath(process.argv[2]);
const temp = await realpath(tmpdir());
const root = await realpath(await mkdtemp(join(temp, 'stackforge-turso-test-')));
assert.equal(dirname(root), temp);
const project = join(root, 'peerly');
const publicKeyPath = join(root, 'fixture-key.pem');
const revision = 'a08eacfcdcb76c4c1e3f90a1e9c0417162a66255';
const host = 'stackforge-test.aws-ap-southeast-1.turso.io';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const base64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(access, namespace = 'default') {
  const claims = [
    base64({ alg: 'EdDSA', typ: 'JWT' }),
    base64({ id: namespace, a: access, exp: Math.trunc(Date.now() / 1000) + 1200 })
  ].join('.');
  return claims + '.' + sign(null, Buffer.from(claims), privateKey).toString('base64url');
}

const reader = token('ro');
const writer = token('rw');
const otherNamespace = token('ro', 'different');
let backend,
  stop,
  app,
  requests = 0;

try {
  await mkdir(project);
  const git = args =>
    run('git', ['-c', 'core.hooksPath=' + join(root, 'disabled-hooks'), ...args], {
      cwd: project,
      timeout: 90000,
      stdoutOnly: true
    });
  await git(['init']);
  await git(['fetch', '--depth=1', 'https://github.com/aryanbatras/peerly.git', revision]);
  await git(['checkout', '--detach', revision]);
  assert.equal((await git(['rev-parse', 'HEAD'])).trim(), revision);
  await writeFile(publicKeyPath, publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' });
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  async function launch(path) {
    stop?.abort();
    await backend;
    stop = new AbortController();
    let processError;
    backend = run(
      binary,
      ['--http-listen-addr', '127.0.0.1:' + port, '--db-path', path, '--auth-jwt-key-file', publicKeyPath],
      { cwd: root, timeout: 0, signal: stop.signal }
    ).catch(error => {
      processError = error;
    });
    for (let attempt = 0; ; attempt++) {
      if (processError) throw processError;
      if (
        await fetch(origin, { signal: AbortSignal.timeout(500) }).then(
          response => {
            void response.body?.cancel();
            return true;
          },
          () => false
        )
      )
        break;
      if (attempt >= 50) throw new Error('The authenticated libSQL engine did not start.');
      await delay(200);
    }
  }
  const database = join(root, 'database');
  await launch(database);
  async function query(sql, auth = writer, status = 200) {
    const response = await fetch(origin + '/v2/pipeline', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests: [{ type: 'execute', stmt: { sql, want_rows: true } }, { type: 'close' }] })
    });
    assert.equal(response.status, status);
    if (status !== 200) {
      await response.body?.cancel();
      return;
    }
    return (await response.json()).results[0];
  }
  app = createApp({
    stateDir: false,
    databaseAdapters: {
      async hostedFetch(url, options) {
        assert.equal(url, 'https://' + host + '/v2/pipeline');
        assert.equal(options.redirect, 'error');
        requests++;
        const body = JSON.parse(options.body);
        assert.match(body.requests[0].stmt.sql, /^SELECT\b/);
        return fetch(origin + '/v2/pipeline', options);
      }
    }
  }).listen(0, '127.0.0.1');
  await once(app, 'listening');
  const local = 'http://127.0.0.1:' + app.address().port;
  const { token: appToken } = await fetch(local + '/api/state').then(response => response.json());
  async function api(path, body, status = 200) {
    const response = await fetch(
      local + '/api/projects/' + path,
      body === undefined
        ? undefined
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-StackForge-Token': appToken },
            body: JSON.stringify(body)
          }
    );
    const result = await response.json();
    assert.equal(response.status, status, result.error);
    assert.equal(
      [reader, writer, otherNamespace].some(secret => JSON.stringify(result).includes(secret)),
      false
    );
    return result;
  }
  const setConnection = (auth, hostname = host) =>
    writeFile(
      join(project, '.env'),
      'TURSO_DATABASE_URL=libsql://' + hostname + '\nTURSO_AUTH_TOKEN=' + auth + '\n'
    );
  await setConnection(reader);
  const { id } = await api('import', { path: project }, 201);
  const { requirements } = await api(id + '/database-discovery');
  const requirementId = requirements.find(
    item => item.variant === 'turso' && item.migrationAdapter === 'drizzle'
  ).id;
  const preview = (fields, status) => api(id + '/database-drizzle-preview', { requirementId, ...fields }, status);
  const first = await preview();
  assert.equal(first.status, 'hosted-review');
  assert.equal(first.target.host, host);
  assert.equal(requests, 0);
  const check = ({ historyPlan }) => preview({ historyCheck: historyPlan });
  assert.equal(
    (await check(first)).migrations.every(item => item.state === 'pending'),
    true
  );
  await setConnection(otherNamespace);
  await preview({ historyCheck: first.historyPlan }, 409);
  assert.ok(['hosted-authentication', 'hosted-target-missing'].includes((await check(await preview())).status));
  await setConnection(reader, 'turso.io.example.com');
  assert.equal((await preview()).status, 'hosted-preview');
  await setConnection(reader);
  await query('CREATE TABLE must_not_exist (id INTEGER PRIMARY KEY);', reader, 403);
  const [migration] = JSON.parse(await readFile(join(project, 'drizzle/meta/_journal.json'), 'utf8')).entries;
  const sql = await readFile(join(project, 'drizzle', migration.tag + '.sql'), 'utf8');
  // Peerly committed its introspected baseline as a comment. Prepare the pre-existing schema, keeping the original file hash.
  const baseline = /\/\*([\s\S]+)\*\/\s*$/.exec(sql)?.[1];
  assert.ok(baseline);
  for (const statement of baseline.split('--> statement-breakpoint').filter(part => part.trim())) {
    const result = await query(statement);
    assert.equal(result.type, 'ok', result.error?.message);
  }
  assert.equal(
    (
      await query(
        'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC);'
      )
    ).type,
    'ok'
  );
  const hash = createHash('sha256').update(sql).digest('hex');
  assert.equal(
    (await query(`INSERT INTO __drizzle_migrations(hash, created_at) VALUES ('${hash}', ${migration.when});`))
      .type,
    'ok'
  );
  const verified = await check(await preview());
  assert.equal(verified.status, 'pending');
  assert.deepEqual(
    verified.migrations.map(item => item.state),
    ['applied', ...Array(10).fill('pending')]
  );
  assert.equal(verified.planId, undefined);
  // Preserve the complete stopped libSQL store, including its recovery journal.
  stop.abort();
  await backend;
  const recovered = join(root, 'recovered');
  await cp(database, recovered, { recursive: true, force: false, errorOnExist: true });
  await launch(database);
  assert.equal((await query("UPDATE __drizzle_migrations SET hash='invalid';")).type, 'ok');
  assert.equal((await check(await preview())).status, 'history-conflict');
  await launch(recovered);
  assert.deepEqual((await check(await preview())).migrations, verified.migrations);
  console.log(
    'Verified Peerly migrations, database-scoped libSQL credentials, drift detection and history after restoring a stopped store.'
  );
} finally {
  if (app) {
    await app.shutdownTasks();
    await new Promise(resolve => app.close(resolve));
  }
  stop?.abort();
  await backend;
  await rm(root, { recursive: true, force: true });
}
