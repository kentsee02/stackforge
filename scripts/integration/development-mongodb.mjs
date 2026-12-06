import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { createApp } from '../../src/http/server.mjs';
import { run } from '../../src/platform/process.mjs';
import { mongoDevelopment, mongoMarker } from '../../src/database/docker/mongo-development.mjs';

const root = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-development-mongodb-')));
const stateDir = join(root, 'state/jobs');
const docker = (args, options) => run('docker', args, { stdoutOnly: true, timeout: 30000, ...options });
const app = createApp({
  stateDir,
  databaseAdapters: {
    developmentPostgres: {
      async command(program, args, options) {
        try {
          return await run(program, args, options);
        } catch (error) {
          if (args.includes('mongorestore')) console.error(error.message);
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
const authorization = { 'X-StackForge-Token': token };
const cleanup = new Set();
const state = () => readFile(join(root, 'state/databases.json'), 'utf8');

async function api(path, body, expected = 200) {
  const response = await fetch(
    origin + '/api/projects/' + path,
    body === undefined
      ? undefined
      : {
          method: 'POST',
          headers: { ...authorization, 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        }
  );
  const result = await response.json();
  assert.equal(response.status, expected, result.error);
  return result;
}

async function fixture(name, value = '') {
  const path = join(root, name);
  const backend = join(path, 'services/backend');
  await mkdir(backend, { recursive: true });
  await writeFile(join(backend, 'package.json'), JSON.stringify({ dependencies: { mongoose: '^8.0.0' } }));
  await writeFile(join(backend, '.env'), 'MONGODB_URI=' + value + '\nMODE=dev\n');
  await writeFile(join(path, '.gitignore'), '.env\n');
  await run('git', ['init'], { cwd: path });
  const { id } = await api('import', { path }, 201);
  return { id, backend };
}

async function provision(project, name) {
  const endpoint = project.id + '/database-development';
  const read = () => api(endpoint);
  const send = (body, status) => api(endpoint, body, status);
  const { options, mongoPort } = await read();
  assert.equal(mongoPort >= 57017, true);
  const [service] = options.filter(item => item.engine === 'mongodb');
  assert.equal(service?.directory, 'services/backend');
  assert.equal(service?.canCreate, true);
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const args = { name, port, targetId: service.id };
  await send({ mode: 'preview', ...args, name: 'admin' }, 409);
  const preview = await send({ mode: 'preview', ...args });
  assert.equal(preview.image, 'docker.io/library/mongo:8.0');
  assert.equal(preview.connections[0]?.variable, 'MONGODB_URI');
  await send({ mode: 'create', ...args, plan: preview.plan, confirm: 'other' }, 409);
  cleanup.add(project.id);
  await send({ mode: 'create', ...args, plan: preview.plan, confirm: name });
  const ready = await read();
  assert.equal(ready.engine, 'mongodb');
  assert.equal(ready.status, 'ready');
  assert.equal(ready.archive.restore, true);
  const record = JSON.parse(await state()).development[project.id];
  assert.equal((await docker(['port', record.container, '27017'])).trim(), '127.0.0.1:' + port);
  const { query } = mongoDevelopment(docker, record.container, record);
  return { ...project, port, name, read, send, ready, record, query };
}

async function transfer(project, action, data = {}, expected = 200, approval, confirmation) {
  const route = '/api/projects/' + project.id + '/database-archive' + (action ? '/' + action : '');
  const response = await fetch(origin + route, {
    method: 'POST',
    headers: {
      ...authorization,
      'Content-Type': action ? 'application/octet-stream' : 'application/json',
      'X-StackForge-Binding': project.ready.archive.id,
      ...(approval && {
        'X-StackForge-Preview': approval,
        'X-StackForge-Target': Buffer.from(confirmation).toString('base64')
      })
    },
    body: action ? data : JSON.stringify(data)
  });
  if (!action && expected === 200) {
    assert.equal(response.status, 200, response.ok ? undefined : (await response.json()).error);
    assert.match(response.headers.get('content-disposition'), /-mongodb\.archive\.sfdb/);
    return Buffer.from(await response.arrayBuffer());
  }
  const result = await response.json();
  assert.equal(response.status, expected, result.error);
  return result;
}

try {
  const upstream = join(root, 'nextjs-template-mongodb');
  const revision = '82abc2e117bf07fbd77b1f82ae46c6d24afe2e75';
  await mkdir(upstream);
  await run('git', ['init'], { cwd: upstream });
  await run(
    'git',
    ['fetch', '--depth', '1', 'https://github.com/mongodb-developer/nextjs-template-mongodb.git', revision],
    { cwd: upstream, timeout: 30000 }
  );
  await run('git', ['checkout', '--detach', 'FETCH_HEAD'], { cwd: upstream });
  const original = await api('import', { path: upstream }, 201);
  const choices = (await api(original.id + '/database-development')).options;
  assert.ok(
    choices.some(
      item =>
        item.engine === 'mongodb' &&
        item.directory === '.' &&
        item.canCreate &&
        item.evidence.includes('package.json')
    )
  );

  const source = await provision(await fixture('source'), 'mongo_source');
  const { id: requirementId } = source.ready.connections[0];
  await source.send({ mode: 'save', requirementId }, 200);
  const env = parseEnv(await readFile(join(source.backend, '.env'), 'utf8'));
  const connection = new URL(env.MONGODB_URI);
  assert.equal(connection.username, 'stackforge');
  assert.match(connection.password, /^[a-f\d]{48}$/);
  assert.equal(connection.searchParams.get('authSource'), source.name);
  assert.equal(env.MODE, 'dev');
  assert.equal((await state()).includes(connection.password), false);
  assert.equal(JSON.stringify(await source.read()).includes(connection.password), false);
  await source.send({ mode: 'save', requirementId }, 409);
  const target = await provision(
    await fixture('target', 'mongodb://stackforge:changeme@127.0.0.1:27017/placeholder'),
    'mongo_target'
  );
  const placeholder = target.ready.connections[0];
  assert.equal(typeof placeholder.revision, 'string');
  await target.send({ mode: 'save', requirementId: placeholder.id, revision: placeholder.revision });

  const emptyArchive = await transfer(source);
  assert.equal((await transfer(target, 'preview', emptyArchive)).objects, 0);
  await source.query(`
    const rows = database.getCollection('app.orders');
    rows.insertOne({ _id: ObjectId('676254366f53b496f117da00'), total: Long('9007199254741000'), data: BinData(0, 'Zm9v') });
    rows.createIndex({ total: 1, _id: -1 }, { name: 'compound' });
    database.createCollection('empty');
  `);
  await source.send({ mode: 'stop' });
  assert.equal((await source.read()).status, 'stopped');
  await source.send({ mode: 'start' });
  assert.equal(await source.query("print(database.getCollection('app.orders').countDocuments());"), '1');
  const archive = await transfer(source);
  assert.equal(
    (await transfer(source, 'preview', archive, 409)).error,
    'MongoDB restore requires a verified empty project database.'
  );
  const modified = Buffer.from(archive);
  modified[modified.length - 1] ^= 1;
  await transfer(target, 'preview', modified, 409);
  await transfer(target, 'preview', Buffer.from('a raw MongoDB archive'), 409);
  const shared = await fixture('shared', `mongodb://stackforge:changeme@localhost:${target.port}/${target.name}`);
  assert.match((await transfer(target, 'preview', archive, 409)).error, /Another project/);
  await writeFile(join(shared.backend, '.env'), 'MONGODB_URI=\n');
  const preview = await transfer(target, 'preview', archive);
  assert.equal(preview.metadata.engine, 'mongodb');
  assert.equal(preview.objects, 2);
  await transfer(target, 'restore', archive, 409, preview.id, 'wrong_name');
  await transfer(target, 'restore', modified, 409, preview.id, target.name);
  assert.equal((await transfer(target, 'restore', archive, 200, preview.id, target.name)).restored, true);
  await transfer(target, 'restore', archive, 409, preview.id, target.name);
  const data = await target.query(`
    const rows = database.getCollection('app.orders');
    print(EJSON.stringify({ document: rows.findOne(), compound: rows.getIndexes().find(item => item.name === 'compound').key,
      empty: database.getCollection('empty').countDocuments() }, { relaxed: false }));
  `);
  assert.match(data, /9007199254741000/);
  assert.match(data, /Zm9v/);
  assert.deepEqual(Object.keys(JSON.parse(data).compound), ['total', '_id']);

  // Recreating a catalog marker with the same contents gives it a different collection UUID.
  await target.query(`owner.drop(); owner.insertOne({_id:'stackforge', key:'${target.record.key}'});`);
  assert.equal((await target.read()).archive, undefined);
  await transfer(target, undefined, {}, 409);
  assert.equal(
    await target.query(`print(database.getCollection(${JSON.stringify(mongoMarker)}).countDocuments());`),
    '1'
  );
  await source.send({ mode: 'stop' });
  await source.send({ mode: 'delete', confirm: 'wrong_volume' }, 409);
  await source.send({ mode: 'delete', confirm: source.ready.volume });
  assert.equal((await source.read()).status, 'absent');
  cleanup.delete(source.id);
  console.log(
    'Verified project-owned MongoDB provisioning, scoped configuration, backup, isolated restore, and catalog replacement protection.'
  );
} finally {
  for (const id of cleanup) {
    const endpoint = id + '/database-development';
    try {
      const { volume, canStop, canDelete } = await api(endpoint);
      if (canStop) await api(endpoint, { mode: 'stop' });
      if (canStop || canDelete) await api(endpoint, { mode: 'delete', confirm: volume });
    } catch (error) {
      console.error('Could not clean up MongoDB fixture:', error.message);
    }
  }
  await app.shutdownTasks();
  await new Promise(resolve => app.close(resolve));
  await rm(root, { recursive: true, force: true });
}
