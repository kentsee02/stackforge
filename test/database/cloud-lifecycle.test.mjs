import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../../src/http/server.mjs';
import { run } from '../../src/platform/process.mjs';

const org = 'org-stackforge-fixture';
const region = 'aws-us-east-2';
const key = 'mock-management-secret';
const password = 'mock-postgres-secret';
const id = 'night-lake-123456';
const branch = 'br-night-lake-123456';
const endpoint = 'ep-night-lake-123456';
const host = `${endpoint}.us-east-2.aws.neon.tech`;
const catalog = 'app_portal';
const cloudPath = `/projects/${id}`;

function providerFixture() {
  const data = { calls: [], state: 'active', catalogId: 834686, creates: 0, removes: 0 };
  const error = status => Response.json({ message: `Provider details ${key}: ${password}` }, { status });
  const database = () => ({
    id: data.catalogId,
    branch_id: branch,
    name: catalog,
    owner_name: 'stackforge_owner'
  });
  data.fetch = async (url, options) => {
    const { origin, pathname, searchParams } = new URL(url);
    const path = pathname.slice('/api/v2'.length);
    assert.equal(origin, 'https://console.neon.tech');
    assert.match(pathname, /^\/api\/v2\//);
    assert.equal(options.redirect, 'error');
    const { method, headers } = options;
    data.calls.push(`${method} ${path}`);
    if (data.revoked || headers.Authorization !== 'Bearer ' + key) return error(401);
    if (path === `/organizations/${org}`) return Response.json({ id: org, plan: 'launch', name: 'Workspace QA' });
    if (path === '/regions')
      return Response.json({ regions: [{ region_id: region, name: 'US East 2', default: true }] });
    if (path === '/projects' && method === 'POST') {
      data.creates++;
      data.entered?.();
      await data.pause;
      if (data.refuse) return error(data.refuse);
      const { project } = JSON.parse(options.body);
      assert.deepEqual(project, {
        org_id: org,
        name: project.name,
        region_id: region,
        pg_version: 17,
        store_passwords: true,
        branch: { name: 'main', database_name: catalog, role_name: 'stackforge_owner' },
        default_endpoint_settings: { autoscaling_limit_min_cu: 0.25, autoscaling_limit_max_cu: 0.25 }
      });
      data.project = {
        id,
        org_id: org,
        name: project.name,
        region_id: region,
        pg_version: 17,
        created_at: new Date().toISOString(),
        creation_source: 'api'
      };
      if (data.timeoutAfterCreate) throw new Error('Synthetic lost response');
      return Response.json(
        { project: data.project, connection_uris: [{ connection_uri: password }] },
        { status: 201 }
      );
    }
    if (path === '/projects') {
      assert.equal(searchParams.get('org_id'), org);
      assert.equal(searchParams.get('search'), data.project.name);
      return Response.json({ projects: [data.project] });
    }
    if (!data.project || data.providerGone) return error(404);
    if (path === cloudPath && method === 'DELETE') {
      assert.equal(data.state, 'idle');
      data.removes++;
      return Response.json({ project: data.project });
    }
    if (path === cloudPath) return Response.json({ project: data.project });
    if (path === cloudPath + '/branches')
      return Response.json({
        branches: [{ id: branch, project_id: id, name: 'main', default: true }],
        pagination: data.branchPage
      });
    if (path === cloudPath + '/endpoints')
      return Response.json({
        endpoints: [
          {
            id: endpoint,
            project_id: id,
            branch_id: branch,
            type: 'read_write',
            host,
            region_id: region,
            current_state: data.state,
            pending_state: data.pending ?? null
          }
        ]
      });
    if (path === `${cloudPath}/branches/${branch}/databases/${catalog}`)
      return Response.json({ database: database() });
    if (path === `${cloudPath}/branches/${branch}/databases`)
      return Response.json({ databases: [database(), ...(data.extra ? [{ name: 'another_catalog' }] : [])] });
    if (path === `${cloudPath}/endpoints/${endpoint}/suspend` && method === 'POST') {
      data.state = 'idle';
      return Response.json({});
    }
    if (path === `${cloudPath}/endpoints/${endpoint}/start` && method === 'POST') {
      data.state = 'active';
      return Response.json({});
    }
    if (path === cloudPath + '/connection_uri') {
      assert.deepEqual(Object.fromEntries(searchParams), {
        branch_id: branch,
        endpoint_id: endpoint,
        database_name: catalog,
        role_name: 'stackforge_owner',
        pooled: 'false'
      });
      return Response.json({
        uri: `postgresql://stackforge_owner:${password}@${data.connectionHost ?? host}/${catalog}?sslmode=require&channel_binding=require`
      });
    }
    assert.fail('Unexpected provider API call ' + method + ' ' + path);
  };
  return data;
}

async function setup(t, provider) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-neon-test-')));
  const project = join(root, 'portal');
  await mkdir(join(project, 'services/api/prisma'), { recursive: true });
  await writeFile(join(project, 'services/api/package.json'), '{"dependencies":{"@prisma/client":"^6.0.0"}}');
  await writeFile(
    join(project, 'services/api/prisma/schema.prisma'),
    'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n'
  );
  await run('git', ['init', '-q'], { cwd: project });
  await writeFile(join(project, '.gitignore'), '.env\n');
  const secrets = new Map();
  let seq = 0;
  const vault = {
    async save(secret) {
      const ref = `fixture-${++seq}`;
      secrets.set(ref, secret);
      return ref;
    },
    async read(ref) {
      return secrets.get(ref);
    },
    async remove(ref) {
      secrets.delete(ref);
    }
  };
  let app, base, token;
  async function stop() {
    await app.shutdownTasks();
    await new Promise(resolve => app.close(resolve));
  }
  async function restart() {
    if (app) await stop();
    app = createApp({
      stateDir: join(root, 'state', 'jobs'),
      databaseAdapters: { vault, neonFetch: provider.fetch }
    }).listen(0, '127.0.0.1');
    await once(app, 'listening');
    base = `http://127.0.0.1:${app.address().port}`;
    ({ token } = await (await fetch(base + '/api/state')).json());
  }
  async function request(path, payload, status = 200, csrf = token) {
    const response = await fetch(
      base + path,
      payload === undefined
        ? undefined
        : {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-StackForge-Token': csrf
            },
            body: JSON.stringify(payload)
          }
    );
    const body = await response.json();
    const contents = JSON.stringify(body);
    assert.ok(!contents.includes(key) && !contents.includes(password), 'Response exposed a cloud credential');
    assert.equal(response.status, status, contents);
    return body;
  }
  await restart();
  t.after(async () => {
    await stop();
    await rm(root, { recursive: true, force: true });
  });
  const imported = await request('/api/projects/import', { path: project }, 201);
  const route = '/api/projects/' + imported.id;
  const get = status => request(route + '/database-cloud', undefined, status);
  const action = (mode, fields = {}, status, csrf) =>
    request(route + '/database-cloud', { mode, ...fields }, status, csrf);
  const permit = (status, suppliedKey = key) =>
    action('authorize', { organization: org, key: suppliedKey }, status);
  async function preview() {
    const configured = await get();
    assert.equal(configured.status, 'configured');
    assert.equal(configured.organization.plan, 'launch');
    assert.deepEqual(
      configured.options.map(item => item.directory),
      ['services/api']
    );
    const args = { targetId: configured.options[0].id, database: catalog, region };
    const plan = await action('preview', args);
    assert.match(plan.target.name, /^stackforge-portal-[a-f\d]{24}$/);
    return { ...args, plan: plan.plan, confirm: catalog, acceptUsage: true };
  }
  return { root, project, route, request, get, action, permit, preview, restart, secrets };
}

test('Neon HTTP lifecycle binds the selected service, provider IDs and explicit write approvals', async t => {
  const provider = providerFixture();
  const f = await setup(t, provider);
  assert.equal((await f.get()).status, 'unconfigured');
  assert.equal(provider.calls.length, 0);
  await f.action('authorize', { organization: org, key }, 403, 'bad-token');
  await f.permit(409, 'fake-management-key');
  assert.equal(f.secrets.size, 0);
  await f.permit();
  assert.deepEqual([...f.secrets.values()], [key]);
  const plan = await f.preview();
  await f.action('create', { ...plan, confirm: 'app_wrong' }, 409);
  await f.action('create', { ...plan, acceptUsage: false }, 409);
  await f.action('create', { ...plan, database: 'another_app', confirm: 'another_app' }, 409);
  assert.equal(provider.creates, 0);
  provider.refuse = 403;
  assert.match((await f.action('create', plan, 409)).error, /lacks permission/);
  assert.equal((await f.get()).status, 'configured');
  provider.refuse = 412;
  assert.match((await f.action('create', plan, 409)).error, /current project or plan settings/);
  assert.equal((await f.get()).status, 'configured');
  provider.refuse = false;
  const entered = Promise.withResolvers();
  const paused = Promise.withResolvers();
  provider.entered = entered.resolve;
  provider.pause = paused.promise;
  const create = f.action('create', plan);
  try {
    await Promise.race([
      entered.promise,
      create.then(() => assert.fail('Creation finished before the provider lock test'))
    ]);
    assert.equal(provider.creates, 3);
    await f.action('create', plan, 409);
  } finally {
    paused.resolve();
  }
  await create;
  assert.equal(provider.creates, 3);
  assert.equal((await f.get()).status, 'provisioning');
  await f.request(f.route + '/remove', { confirmName: 'portal' }, 409);
  await f.restart();
  await f.action('refresh');
  const active = await f.get();
  assert.equal(active.status, 'active');
  assert.equal(active.target.id, id);
  assert.equal(active.canDelete, false);
  assert.deepEqual(
    active.connections.map(item => item.file),
    ['services/api/.env']
  );
  const setting = active.connections[0];
  const save = { requirementId: setting.id, revision: setting.revision };
  provider.connectionHost = 'elsewhere.example';
  await f.action('save', save, 409);
  provider.connectionHost = undefined;
  await f.action('save', save);
  const file = await readFile(join(f.project, setting.file), 'utf8');
  assert.ok(file.includes(`postgresql://stackforge_owner:${password}@${host}/${catalog}`));
  await f.action('save', save, 409);

  const shared = join(f.root, 'consumer');
  await mkdir(shared);
  await writeFile(
    join(shared, '.env'),
    `DATABASE_URL=postgresql://app:test-password@${host.replace(endpoint, endpoint + '-pooler')}/${catalog}?sslmode=require\n`
  );
  const consumer = await f.request('/api/projects/import', { path: shared }, 201);
  assert.match((await f.action('suspend', {}, 409)).error, /Another project uses this database/);
  await f.request('/api/projects/' + consumer.id + '/remove', { confirmName: 'consumer' });
  await f.action('suspend');
  assert.equal((await f.get()).canStart, true);
  await f.action('start');
  assert.equal((await f.get()).canSuspend, true);
  await f.action('suspend');
  provider.branchPage = { next: 'opaque-token' };
  assert.equal((await f.get()).canDelete, false);
  await f.action('delete-preview', {}, 409);
  provider.branchPage = undefined;
  const removal = await f.action('delete-preview');
  assert.equal(removal.target.id, id);
  const deleteArgs = { plan: removal.plan, confirm: removal.target.name };
  await f.action('delete', { ...deleteArgs, confirm: 'other-project' }, 409);
  provider.extra = true;
  await f.action('delete', deleteArgs, 409);
  provider.extra = false;
  provider.catalogId++;
  await f.action('delete', deleteArgs, 409);
  provider.catalogId--;
  await f.permit();
  await f.action('delete', deleteArgs, 409);
  const revised = await f.action('delete-preview');
  await f.action('delete', { plan: revised.plan, confirm: revised.target.name });
  assert.equal(provider.removes, 1);
  assert.equal((await f.get()).status, 'deleting');
  assert.equal((await f.action('refresh')).changed, false);
  provider.providerGone = true;
  await f.action('refresh');
  assert.equal((await f.get()).status, 'configured');
  provider.revoked = true;
  const inaccessible = await f.get();
  assert.equal(inaccessible.status, 'access-unverified');
  assert.equal(inaccessible.organization.id, org);
  assert.match(inaccessible.problem, /rejected the management key/);
  await f.action('disconnect');
  assert.equal(f.secrets.size, 0);
  for (const name of ['databases.json', 'database-operations.jsonl']) {
    const state = await readFile(join(f.root, 'state', name), 'utf8');
    assert.ok(!state.includes(key) && !state.includes(password));
  }
});

test('Neon only offers local imports with PostgreSQL evidence before asking for a key', async t => {
  const provider = providerFixture();
  const f = await setup(t, provider);
  const base = join(f.root, 'mysql');
  await mkdir(base);
  await writeFile(join(base, '.env.example'), 'DATABASE_URL=mysql://app:changeme@127.0.0.1:3306/example\n');
  const imported = await f.request('/api/projects/import', { path: base }, 201);
  const route = `/api/projects/${imported.id}/database-cloud`;
  assert.equal((await f.request(route)).status, 'no-service');
  await f.request(route, { mode: 'authorize', organization: org, key }, 409);
  assert.equal(provider.calls.length, 0);
});

test('a lost Neon creation response recovers the original project after restart without duplicating it', async t => {
  const provider = providerFixture();
  provider.timeoutAfterCreate = true;
  const f = await setup(t, provider);
  await f.permit();
  const plan = await f.preview();
  await f.action('create', plan, 409);
  assert.equal((await f.get()).status, 'creation-unverified');
  await f.restart();
  await f.action('create', plan, 409);
  assert.equal(provider.creates, 1);
  provider.project.creation_source = 'console';
  await f.action('refresh', {}, 409);
  provider.project.creation_source = 'api';
  await f.action('refresh');
  assert.equal((await f.get()).target.id, id);
  assert.equal(provider.creates, 1);
});
