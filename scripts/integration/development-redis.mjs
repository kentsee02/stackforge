import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { createApp } from '../../src/http/server.mjs';
import { archiveBackup } from '../../src/database/backup/archive.mjs';
import { redisCli, redisOwnerFile } from '../../src/database/docker/redis-development.mjs';
import { run } from '../../src/platform/process.mjs';

const root = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-development-redis-')));
const docker = (args, options) => run('docker', args, { stdoutOnly: true, timeout: 30000, ...options });
const app = createApp({
  stateDir: join(root, 'state/jobs'),
  databaseAdapters: {
    developmentPostgres: {
      async command(program, args, options) {
        try {
          return await run(program, args, options);
        } catch (error) {
          if (args.includes('redis-cli') || args.some(arg => arg.includes('redis-check-rdb')))
            console.error(error.message);
          throw error;
        }
      }
    }
  }
});
app.listen(0, '127.0.0.1');
await once(app, 'listening');
const origin = 'http://127.0.0.1:' + app.address().port;
const { token } = await fetch(origin + '/api/state').then(response => response.json());
const headers = { 'X-StackForge-Token': token };
const cleanup = new Set();
const state = () => readFile(join(root, 'state/databases.json'), 'utf8');

async function api(path, body, expected = 200) {
  const response = await fetch(
    origin + '/api/projects/' + path,
    body === undefined
      ? undefined
      : {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        }
  );
  const result = await response.json();
  assert.equal(response.status, expected, result.error);
  return result;
}

async function fixture(name, url = '', primary = false) {
  const path = join(root, name);
  const worker = join(path, 'services/worker');
  await mkdir(worker, { recursive: true });
  await writeFile(
    join(worker, 'package.json'),
    JSON.stringify({ dependencies: { bullmq: '^5.0.0', ...(primary && { pg: '^8.0.0' }) } })
  );
  const postgres = primary ? 'DATABASE_URL=postgresql://worker@localhost:5432/worker\n' : '';
  await writeFile(join(worker, '.env'), 'WORKER_REDIS_URI=' + url + '\nMODE=dev\n' + postgres);
  await writeFile(join(path, '.gitignore'), '.env\n');
  await run('git', ['init'], { cwd: path });
  return { ...(await api('import', { path }, 201)), worker };
}

async function provision(project, name) {
  const endpoint = project.id + '/database-development';
  const read = () => api(endpoint);
  const send = (body, status) => api(endpoint, body, status);
  const { options, redisPort } = await read();
  assert.ok(redisPort >= 56379);
  const service = options.find(item => item.engine === 'redis');
  assert.equal(service?.directory, 'services/worker');
  assert.equal(service?.canCreate, true);
  assert.equal(
    options.some(item => item.status === 'conflict'),
    false
  );
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const args = { name, port, targetId: service.id };
  const preview = await send({ mode: 'preview', ...args });
  assert.equal(preview.image, 'docker.io/library/redis:8.0');
  assert.equal(preview.catalog, '0');
  assert.equal(preview.connections[0]?.variable, 'WORKER_REDIS_URI');
  await send({ mode: 'create', ...args, plan: preview.plan, confirm: 'wrong' }, 409);
  cleanup.add(project.id);
  await send({ mode: 'create', ...args, plan: preview.plan, confirm: name });
  const ready = await read();
  assert.equal(ready.engine, 'redis');
  assert.equal(ready.status, 'ready');
  assert.equal(ready.archive.restore, true);
  const record = JSON.parse(await state()).development[project.id];
  assert.equal((await docker(['port', record.container, '6379'])).trim(), '127.0.0.1:' + port);
  return { ...project, name, port, ready, record, read, send, query: redisCli(docker, record.container) };
}

async function archive(project, { mode, data, approval, confirmed, expected = 200 } = {}) {
  const route = '/api/projects/' + project.id + '/database-archive' + (mode ? '/' + mode : '');
  const response = await fetch(origin + route, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': mode ? 'application/octet-stream' : 'application/json',
      'X-StackForge-Binding': project.ready.archive.id,
      ...(approval && {
        'X-StackForge-Preview': approval,
        'X-StackForge-Target': Buffer.from(confirmed).toString('base64')
      })
    },
    body: mode ? data : '{}'
  });
  if (!mode && expected === 200) {
    assert.equal(response.status, 200, response.ok ? undefined : (await response.json()).error);
    assert.match(response.headers.get('content-disposition'), /-redis\.rdb\.sfdb/);
    return Buffer.from(await response.arrayBuffer());
  }
  const result = await response.json();
  assert.equal(response.status, expected, result.error);
  return result;
}

try {
  const upstream = join(root, 'redis-chat');
  await mkdir(upstream);
  await run('git', ['init'], { cwd: upstream });
  await run(
    'git',
    [
      'fetch',
      '--depth',
      '1',
      'https://github.com/redis-developer/basic-redis-chat-app-demo-nodejs.git',
      '81157aac8bc67ecb78dd60b61ba2faba5fb4d530'
    ],
    { cwd: upstream, timeout: 30000 }
  );
  await run('git', ['checkout', '--detach', 'FETCH_HEAD'], { cwd: upstream });
  const imported = await api('import', { path: upstream }, 201);
  const suggested = (await api(imported.id + '/database-development')).options;
  assert.ok(
    suggested.some(
      option => option.engine === 'redis' && option.canCreate && option.evidence.includes('package.json')
    )
  );

  const source = await provision(await fixture('source', '', true), 'source_redis');
  const { id: requirementId } = source.ready.connections[0];
  await source.send({ mode: 'save', requirementId });
  const env = parseEnv(await readFile(join(source.worker, '.env'), 'utf8'));
  const url = new URL(env.WORKER_REDIS_URI);
  assert.equal(url.username, 'stackforge');
  assert.match(url.password, /^[a-f0-9]{48}$/);
  assert.equal(url.pathname, '/0');
  assert.equal(env.MODE, 'dev');
  assert.equal((await state()).includes(url.password), false);
  assert.equal(JSON.stringify(await source.read()).includes(url.password), false);
  await source.send({ mode: 'save', requirementId }, 409);
  const appCli = args =>
    docker(
      [
        'exec',
        source.record.container,
        'sh',
        '-ec',
        'REDISCLI_AUTH="$STACKFORGE_REDIS_PASSWORD" exec redis-cli -e --raw -D "" --user stackforge "$@"',
        'stackforge',
        ...args
      ],
      { stdoutLimit: 32 * 1024 }
    );
  assert.equal(await appCli(['PING']), 'PONG');
  assert.match(await appCli(['INFO']), /redis_version:8\.0\.[0-9]+/);
  assert.match(await appCli(['INFO', 'memory']), /maxmemory_policy:noeviction/);
  await assert.rejects(appCli(['CONFIG', 'GET', '*']), /NOPERM/);
  await assert.rejects(docker(['exec', source.record.container, 'redis-cli', '-e', 'PING']), /NOAUTH/);
  const target = await provision(await fixture('target', 'redis://:changeme@localhost:6379/0'), 'target_redis');
  const choice = target.ready.connections[0];
  assert.equal(typeof choice.revision, 'string');
  await target.send({ mode: 'save', requirementId: choice.id, revision: choice.revision });
  const emptyBackup = await archive(source);
  assert.equal((await archive(target, { mode: 'preview', data: emptyBackup })).objects, 0);

  const expiringKey = 'short_lived_key';
  const soon = Date.now() + 6000;
  await source.query(['SET', expiringKey, 'gone', 'PXAT', String(soon)]);
  const expiringBackup = await archive(source);
  assert.ok(expiringBackup.includes(Buffer.from(expiringKey)));
  await delay(Math.max(0, soon - Date.now() + 100));
  const expired = await archive(target, { mode: 'preview', data: expiringBackup });
  assert.equal(expired.objects, 0);
  await archive(target, { mode: 'restore', data: expiringBackup, approval: expired.id, confirmed: target.name });
  assert.equal(await target.query(['EXISTS', expiringKey]), '0');

  const deadline = Date.now() + 300000;
  const binary = Buffer.from([0, 13, 10, 128, 255]);
  await source.query(['-x', 'SET', 'binary'], { input: binary });
  await source.query(['SET', 'temporary', 'expiry', 'PXAT', String(deadline)]);
  await source.query(['HSET', 'hash', 'field', 'value']);
  await source.query(['RPUSH', 'list', 'first', 'second']);
  await source.query(['SADD', 'set', 'cat', 'dog']);
  await source.query(['ZADD', 'scores', '1', 'first', '2', 'second']);
  await source.query(['XADD', 'stream', '1700000000000-0', 'value', 'message']);
  await source.query(['XGROUP', 'CREATE', 'stream', 'readers', '0']);
  await source.query(['XREADGROUP', 'GROUP', 'readers', 'reader', 'STREAMS', 'stream', '>']);
  await source.query([
    'FUNCTION',
    'LOAD',
    "#!lua name=fixture\nredis.register_function('example', function() return 1 end)"
  ]);
  assert.match((await archive(source, { expected: 409 })).error, /function libraries/);
  await source.query(['FUNCTION', 'DELETE', 'fixture']);
  if ((await source.query(['COMMAND', 'INFO', 'FT._LIST'])).trim()) {
    await source.query([
      'FT.CREATE',
      'fixture_index',
      'ON',
      'HASH',
      'PREFIX',
      '1',
      'documents:',
      'SCHEMA',
      'title',
      'TEXT'
    ]);
    assert.match((await archive(source, { expected: 409 })).error, /search indexes/);
    await source.query(['FT.DROPINDEX', 'fixture_index']);
  }
  if ((await source.query(['COMMAND', 'INFO', 'JSON.SET'])).trim()) {
    await source.query(['JSON.SET', 'fixture_json', '$', '{}']);
    assert.match((await archive(source, { expected: 409 })).error, /core key types/);
    await source.query(['DEL', 'fixture_json']);
  }
  await source.send({ mode: 'stop' });
  assert.equal((await source.read()).status, 'stopped');
  await source.send({ mode: 'start' });
  assert.equal(await source.query(['DBSIZE']), '7');

  const data = await archive(source);
  const rejected = await archive(source, { mode: 'preview', data, expected: 409 });
  assert.match(rejected.error, /verified empty/);
  const corrupted = Buffer.from(data);
  corrupted[corrupted.length - 1] ^= 1;
  await archive(target, { mode: 'preview', data: corrupted, expected: 409 });
  const raw = Buffer.from('REDIS0012invalid');
  await archive(target, { mode: 'preview', data: raw, expected: 409 });
  const invalidNative = archiveBackup({ data: raw, project: 'test', engine: 'redis', version: '8.0.0' }).data;
  assert.match(
    (await archive(target, { mode: 'preview', data: invalidNative, expected: 409 })).error,
    /verified in isolation/
  );
  const shared = await fixture('shared', `redis://:changeme@localhost:${target.port}/0`);
  assert.match((await archive(target, { mode: 'preview', data, expected: 409 })).error, /Another project/);
  await target.send({ mode: 'stop' });
  assert.match(
    (await target.send({ mode: 'delete', confirm: target.ready.volume }, 409)).error,
    /Another project/
  );
  await target.send({ mode: 'start' });
  await writeFile(join(shared.worker, '.env'), 'WORKER_REDIS_URI=\n');

  const preview = await archive(target, { mode: 'preview', data });
  assert.equal(preview.name, target.name);
  assert.equal(preview.metadata.engine, 'redis');
  assert.equal(preview.objects, 7);
  const restore = { mode: 'restore', data, approval: preview.id, confirmed: target.name };
  await archive(target, { ...restore, confirmed: 'wrong', expected: 409 });
  await archive(target, { ...restore, data: corrupted, expected: 409 });
  await target.query(['SET', 'raced', 'preserve']);
  await archive(target, { ...restore, expected: 409 });
  assert.equal(await target.query(['GET', 'raced']), 'preserve');
  await target.query(['DEL', 'raced']);
  assert.equal((await archive(target, restore)).restored, true);
  await archive(target, { ...restore, expected: 409 });
  assert.deepEqual(await target.query(['GET', 'binary'], { binaryLimit: 32 }), binary);
  assert.equal(await target.query(['PEXPIRETIME', 'temporary']), String(deadline));
  assert.equal(await target.query(['HGET', 'hash', 'field']), 'value');
  assert.equal(await target.query(['LRANGE', 'list', '0', '-1']), 'first\nsecond');
  assert.equal(await target.query(['SISMEMBER', 'set', 'dog']), '1');
  assert.equal(await target.query(['ZSCORE', 'scores', 'second']), '2');
  assert.match(await target.query(['XRANGE', 'stream', '-', '+']), /1700000000000-0\nvalue\nmessage/);
  assert.match(await target.query(['XPENDING', 'stream', 'readers']), /^1\n1700000000000-0/);
  await target.send({ mode: 'stop' });
  await target.send({ mode: 'start' });
  assert.equal(await target.query(['DBSIZE']), '7');
  await docker([
    'exec',
    target.record.container,
    'sh',
    '-ec',
    'printf changed > "$1"',
    'stackforge',
    redisOwnerFile
  ]);
  assert.equal((await target.read()).archive, undefined);
  await archive(target, { expected: 409 });
  await source.send({ mode: 'stop' });
  await source.send({ mode: 'delete', confirm: 'wrong' }, 409);
  await source.send({ mode: 'delete', confirm: source.ready.volume });
  cleanup.delete(source.id);
  console.log(
    'Verified real Redis provisioning, access control, RDB backup, isolated recovery, six key types, absolute expiry, and shared-use protection.'
  );
} finally {
  for (const id of cleanup) {
    const endpoint = id + '/database-development';
    try {
      const { volume, canStop, canDelete } = await api(endpoint);
      if (canStop) await api(endpoint, { mode: 'stop' });
      if (canStop || canDelete) await api(endpoint, { mode: 'delete', confirm: volume });
    } catch (error) {
      console.error('Could not clean up Redis fixture:', error.message);
    }
  }
  await app.shutdownTasks();
  await new Promise(resolve => app.close(resolve));
  await rm(root, { recursive: true, force: true });
}
