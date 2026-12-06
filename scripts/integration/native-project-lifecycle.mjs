import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';
import { createApp } from '../../src/http/server.mjs';
import { run } from '../../src/platform/process.mjs';
import { databaseVault } from '../../src/database/security/vault.mjs';
import { renameNativeTestDirectory, withNativeTestCleanup } from './native-test-cleanup.mjs';

const temp = await realpath(tmpdir());
const root = await realpath(await mkdtemp(join(temp, 'sf-native-')));
assert.equal(dirname(root), temp);
const state = join(root, 'state');
const registryFile = join(state, 'databases.json');
const vault = databaseVault(join(state, 'credentials'));
let app, api, owned;

async function startServer() {
  app = createApp({ stateDir: join(state, 'jobs') }).listen(0, '127.0.0.1');
  await once(app, 'listening');
  const origin = 'http://127.0.0.1:' + app.address().port;
  const { token } = await fetch(origin + '/api/state').then(result => result.json());
  api = async (path, body, status = 200) => {
    const response = await fetch(origin + '/api/projects/' + path, {
      ...(body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-StackForge-Token': token },
            body: JSON.stringify(body)
          }),
      signal: AbortSignal.timeout(300000)
    });
    const result = await response.json();
    assert.equal(response.status, status, result.error);
    return result;
  };
}

async function stopServer() {
  if (!app) return;
  await app.shutdownTasks();
  await new Promise(resolve => app.close(resolve));
  app = undefined;
}

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

async function fixture(engine, name) {
  const path = join(root, name);
  await mkdir(join(path, 'prisma'), { recursive: true });
  const provider = engine === 'postgres' ? 'postgresql' : 'mysql';
  await writeFile(
    join(path, 'prisma/schema.prisma'),
    `datasource db {\n  provider = "${provider}"\n  url = env("DATABASE_URL")\n}`
  );
  await writeFile(join(path, '.gitignore'), '.env\n');
  await run('git', ['init', '-q'], { cwd: path });
  const { id } = await api('import', { path }, 201);
  return { id, path };
}

async function verify(engine) {
  const { id, path } = await fixture(engine, engine + ' project');
  const route = id + '/database-development';
  const { options, native } = await api(route);
  assert.equal(native[engine].status, 'ready');
  const target = options.find(option => option.engine === engine && option.canCreate);
  assert.ok(target);
  const fields = { provider: 'native', port: await freePort(), name: 'project_catalog', targetId: target.id };
  const preview = await api(route, { mode: 'preview', ...fields });
  assert.equal(preview.provider, 'native');
  assert.equal(preview.connections[0]?.variable, 'DATABASE_URL');
  const catalog = join(state, 'native-databases', preview.storage);
  await assert.rejects(stat(catalog), { code: 'ENOENT' });
  await api(route, { ...fields, mode: 'create', plan: preview.plan, confirm: 'wrong_name' }, 409);
  owned = { route, storage: preview.storage };
  await api(route, { ...fields, mode: 'create', plan: preview.plan, confirm: fields.name });
  const ready = await api(route);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.canStop, true);
  const registry = await readFile(registryFile, 'utf8');
  const record = JSON.parse(registry).development[id];
  const credentials = JSON.parse(await vault.read(record.credentials));
  for (const secret of [credentials.application, credentials.admin]) {
    assert.equal(JSON.stringify({ preview, ready }).includes(secret), false);
    assert.equal(registry.includes(secret), false);
  }
  const requirement = ready.connections[0];
  await api(route, { mode: 'save', requirementId: requirement.id, revision: requirement.revision });
  const { DATABASE_URL } = parseEnv(await readFile(join(path, '.env'), 'utf8'));
  const url = new URL(DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, String(fields.port));
  assert.equal(url.password === credentials.application, true);
  const { bindings } = await api(id + '/database-discovery');
  const binding = bindings.find(item => item.instance.provider === 'local');
  const { installation } = await api(id + '/database-local-check', { bindingId: binding.id });
  assert.equal(installation.kind, 'project-native');
  assert.equal(installation.serviceStatus, 'running');
  const initialization = await api(id + '/database-initialization-plan', {
    bindingId: binding.id,
    user: url.username,
    password: url.password
  });
  assert.equal(initialization.exists, true);
  assert.equal(initialization.verified, true);
  await api(route, { mode: 'delete', confirm: preview.storage }, 409);
  await stopServer();
  await startServer();
  assert.equal((await api(route)).status, 'ready');
  await api(route, { mode: 'stop' });
  assert.equal((await api(route)).status, 'stopped');
  await api(route, { mode: 'start' });
  assert.equal((await api(route)).status, 'ready');
  await api(route, { mode: 'stop' });
  const data = join(catalog, 'data');
  await renameNativeTestDirectory(catalog, 'data', 'data-original');
  await mkdir(data);
  await writeFile(join(data, 'keep.txt'), 'replacement');
  try {
    await api(route, { mode: 'delete', confirm: preview.storage }, 409);
    assert.equal(await readFile(join(data, 'keep.txt'), 'utf8'), 'replacement');
  } finally {
    assert.equal(dirname(data), catalog);
    await rm(join(data, 'keep.txt'));
    await renameNativeTestDirectory(catalog, 'data', 'data-replacement');
    await renameNativeTestDirectory(catalog, 'data-original', 'data');
  }
  const other = await fixture(engine, engine + ' shared caller');
  await writeFile(join(other.path, '.env'), 'DATABASE_URL=' + DATABASE_URL);
  const shared = await api(route, { mode: 'delete', confirm: preview.storage }, 409);
  assert.match(shared.error, /Another project uses this database/);
  await rm(join(other.path, '.env'));
  await api(route, { mode: 'delete', confirm: preview.storage }, 200);
  owned = undefined;
  await assert.rejects(stat(catalog), { code: 'ENOENT' });
  await assert.rejects(vault.read(record.credentials));
  assert.equal((await api(route)).status, 'absent');
  console.log(
    'Verified ' +
      engine +
      ' project preview, creation, connection, restart, shared use, replaced directory and deletion through the API.'
  );
}

await withNativeTestCleanup(root, async () => {
  try {
    await startServer();
    for (const engine of ['postgres', 'mysql']) await verify(engine);
  } finally {
    if (owned && api) {
      await api(owned.route, { mode: 'stop' }).catch(() => {});
      await api(owned.route, { mode: 'delete', confirm: owned.storage }).catch(() => {});
    }
    await stopServer();
  }
});
