import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkEnvironment } from '../../src/generation/environment.mjs';
import { catalog, validateOptions } from '../../src/generation/catalog.mjs';
import { generateProject } from '../../src/generation/generator.mjs';
import { publishProject } from '../../src/platform/git.mjs';
import { run } from '../../src/platform/process.mjs';
import { ProjectOperations } from '../../src/projects/project-operations.mjs';
import { assertDirectoryIdentity, directoryIdentity } from '../../src/platform/project-identity.mjs';
import { createApp } from '../../src/http/server.mjs';
import { normalizeTemplate, parseTemplateFile } from '../../public/create/template-store.js';

const base = {
  name: 'test-project',
  parentDir: tmpdir(),
  frontend: 'vue',
  backend: 'express',
  database: 'none',
  install: false,
  git: true
};
const healthy = {
  nodeVersion: '24.1.0',
  npm: async () => '12.0.0',
  portAvailable: async () => true,
  fetchImpl: async () => new Response('{}'),
  run: async (command, args) => {
    if (command === 'git') return args.includes('--version') ? 'git version 2.51.0' : 'configured';
    if (command === 'javac') return 'javac 21.0.1';
    if (command === 'docker') return args.includes('info') ? '28.0.0' : '2.40.0';
    if (command === 'gh' && args.includes('user')) return 'test-owner';
    if (command === 'gh' && args.some(value => value.startsWith('repos/')))
      throw new Error('Not Found (HTTP 404)');
    return 'gh version 2.80.0';
  }
};

test('HTTP errors redact project view diagnostics and keep unexpected exceptions private', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'stackforge-http-error-'));
  await mkdir(join(folder, 'backend'));
  await writeFile(join(folder, 'backend', '.env'), 'DB_PASSWORD=project-env-canary\n');
  const operations = new ProjectOperations();
  operations.git = async () => {
    throw new Error(
      'Could not read Git status at postgres://user:project-view-canary@localhost/app with project-env-canary'
    );
  };
  const app = createApp({
    stateDir: false,
    operations,
    inspectEnvironment: async () => {
      throw new Error('uncaught-exception-canary');
    }
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await app.shutdownTasks();
    await new Promise(resolve => app.close(resolve));
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  });
  const origin = 'http://127.0.0.1:' + app.address().port;
  const { token } = await (await fetch(origin + '/api/state')).json();
  const imported = await fetch(origin + '/api/projects/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-StackForge-Token': token },
    body: JSON.stringify({ path: folder })
  });
  assert.equal(imported.status, 201);
  const { id } = await imported.json();
  const git = await fetch(origin + '/api/projects/' + id + '/git');
  assert.equal(git.status, 409);
  const diagnostic = (await git.json()).error;
  assert.match(diagnostic, /Could not read Git status/);
  assert.doesNotMatch(diagnostic, /project-view-canary|project-env-canary|postgres:\/\//);
  const environment = await fetch(origin + '/api/environment');
  assert.equal(environment.status, 500);
  assert.deepEqual(await environment.json(), {
    error: 'StackForge could not complete this request. Try again.',
    code: 'INTERNAL_ERROR'
  });
});

test('local Git initialization checks installation but never requests authentication or commit identity', async () => {
  const calls = [];
  const report = await checkEnvironment(base, {
    ...healthy,
    run: async (command, args, settings) => {
      calls.push([command, args]);
      return healthy.run(command, args, settings);
    }
  });
  assert.equal(report.canCreate, true);
  assert.equal(
    report.checks.some(item => ['identity', 'github'].includes(item.id)),
    false
  );
  assert.equal(
    calls.some(([command]) => command === 'gh'),
    false
  );
});

test('missing prerequisites block only operations that need them during creation', async () => {
  const offline = {
    ...healthy,
    run: async () => {
      throw new Error('not installed');
    },
    portAvailable: async () => false
  };
  const onlyFiles = await checkEnvironment({ ...base, git: false, backend: 'spring', database: 'mysql' }, offline);
  assert.equal(onlyFiles.canCreate, true);
  for (const id of ['java', 'docker', 'docker-engine', 'port-5173', 'port-8080', 'port-3306'])
    assert.equal(onlyFiles.checks.find(item => item.id === id).status, 'warning');
  const installing = await checkEnvironment({ ...base, git: false, backend: 'spring', install: true }, offline);
  assert.equal(installing.checks.find(item => item.id === 'java').status, 'error');
  const nestOnly = await checkEnvironment(
    { ...base, frontend: 'none', backend: 'nestjs', git: false, install: true },
    healthy
  );
  for (const id of ['npm', 'npm-network']) assert.equal(nestOnly.checks.find(item => item.id === id).status, 'ok');
  assert.equal(
    nestOnly.checks.some(item => item.id === 'java'),
    false
  );
  const gitRequired = await checkEnvironment(base, offline);
  assert.equal(gitRequired.checks.find(item => item.id === 'git').status, 'error');
  const tooOld = await checkEnvironment(base, { ...healthy, nodeVersion: '22.11.0' });
  assert.equal(tooOld.checks.find(item => item.id === 'node').status, 'error');
});

test('detects unavailable network, existing folders and missing commit identity without creating files', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'stackforge-check-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  await mkdir(join(parent, base.name));
  const report = await checkEnvironment(
    { ...base, parentDir: parent, commit: true },
    {
      ...healthy,
      fetchImpl: async () => {
        throw new Error('offline');
      },
      run: async (command, args) => (args.includes('config') ? '' : healthy.run(command, args))
    }
  );
  for (const id of ['identity', 'npm-network', 'destination'])
    assert.equal(report.checks.find(item => item.id === id).status, 'error');
  assert.deepEqual(await readdir(parent), [base.name]);
  const specified = await checkEnvironment(
    { ...base, commit: true, authorName: 'Example', authorEmail: 'example@example.com' },
    healthy
  );
  assert.equal(specified.checks.find(item => item.id === 'identity').status, 'ok');
});

test('GitHub checks account and new repository availability only when publication is selected', async () => {
  const options = { ...base, commit: true, publish: true };
  assert.equal((await checkEnvironment(options, healthy)).canCreate, true);
  const taken = await checkEnvironment(options, {
    ...healthy,
    run: async (command, args) =>
      args.some(value => value.startsWith('repos/')) ? '42' : healthy.run(command, args)
  });
  assert.equal(taken.checks.find(item => item.id === 'repo-name').status, 'error');
  const noAuth = await checkEnvironment(options, {
    ...healthy,
    run: async (command, args) => {
      if (command === 'gh') throw new Error('not logged in');
      return healthy.run(command, args);
    }
  });
  assert.equal(noAuth.checks.find(item => item.id === 'github').status, 'error');
});

test('validates Git step dependencies and command-sensitive identity input', () => {
  for (const input of [
    { commit: true, git: false },
    { publish: true },
    { visibility: 'internal' },
    { repoName: '../other' },
    { authorName: 'person\nother' },
    { authorEmail: 'invalid' }
  ])
    assert.throws(() => validateOptions({ ...base, ...input }));
  assert.equal(
    validateOptions({ ...base, commit: true, authorName: 'Name & Company', authorEmail: 'example@example.com' })
      .authorName,
    'Name & Company'
  );
});

test('portable templates whitelist configuration and strip paths, identities and publication authority', () => {
  const item = normalizeTemplate(
    {
      name: '我的模板',
      config: {
        ...base,
        backend: 'nestjs',
        groupId: 'com.example',
        commit: true,
        publish: true,
        parentDir: '/secret',
        authorEmail: 'private@example.com',
        token: 'secret'
      }
    },
    catalog
  );
  assert.deepEqual(
    Object.keys(item.config).sort(),
    ['backend', 'commit', 'database', 'frontend', 'git', 'groupId', 'install'].sort()
  );
  const text = JSON.stringify({ format: 'stackforge-presets', version: 1, templates: [item] });
  assert.deepEqual(parseTemplateFile(text, catalog), [item]);
  assert.throws(() => parseTemplateFile(text.replace('"version":1', '"version":2'), catalog));
  assert.throws(
    () =>
      parseTemplateFile(
        JSON.stringify({ format: 'stackforge-presets', version: 1, templates: [item, item] }),
        catalog
      ),
    /duplicate names/i
  );
  assert.throws(() => parseTemplateFile(' '.repeat(65537)), /64 KB/);
  assert.throws(() =>
    normalizeTemplate({ name: 'bad', config: { ...item.config, backend: 'none', database: 'mysql' } }, catalog)
  );
  assert.equal(
    normalizeTemplate({ name: 'SQLite', config: { ...item.config, database: 'sqlite' } }, catalog).config.database,
    'sqlite'
  );
  const taskList = {
    ...item.config,
    frontend: 'vue',
    backend: 'express',
    database: 'sqlite',
    starter: 'task-list'
  };
  assert.equal(normalizeTemplate({ name: 'Task list', config: taskList }, catalog).config.starter, 'task-list');
  assert.throws(() =>
    normalizeTemplate({ name: 'Wrong stack', config: { ...taskList, database: 'mysql' } }, catalog)
  );
});

test('real first commit records the provided local identity and excludes .env', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'stackforge-commit-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const result = await generateProject(
    {
      ...base,
      parentDir: parent,
      database: 'mysql',
      commit: true,
      authorName: 'Name & Company',
      authorEmail: 'example@example.com'
    },
    () => {},
    {
      fetchImpl: async () => new Response('{"version":"1.2.3"}'),
      run: (command, args, options) => run(command, ['-c', 'commit.gpgsign=false', ...args], options)
    }
  );
  const tracked = await run('git', ['ls-files'], { cwd: result.path });
  assert.match(tracked, /\.env.example/);
  assert.equal(tracked.split(/\r?\n/).includes('.env'), false);
  assert.equal(
    (await run('git', ['log', '-1', '--format=%an|%ae'], { cwd: result.path })).trim(),
    'Name & Company|example@example.com'
  );
  assert.equal(result.committed, true);
});

test('publication retry reuses only its recorded remote, verifies account, and never creates a second repository', async t => {
  const root = await mkdtemp(join(tmpdir(), 'stackforge-publish-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.git'));
  let creations = 0,
    pushes = 0,
    origin = '',
    account = 'test-owner';
  const remote = { id: 42, full_name: 'test-owner/test-project', private: true };
  const command = async (bin, args) => {
    if (bin === 'gh' && args.includes('user')) return account;
    if (bin === 'gh' && args.includes('user/repos')) {
      creations++;
      return JSON.stringify(remote);
    }
    if (bin === 'gh') return JSON.stringify(remote);
    if (args.includes('get-url')) {
      if (!origin) throw new Error('no origin');
      return origin;
    }
    if (args.includes('add')) {
      origin = args.at(-1);
      return '';
    }
    if (args.includes('push')) {
      pushes++;
      if (pushes === 1) throw new Error('connection lost');
      return '';
    }
    throw new Error('Unexpected command');
  };
  const options = validateOptions({ ...base, commit: true, publish: true });
  await assert.rejects(
    publishProject(root, options, () => {}, command),
    /connection lost/
  );
  assert.equal(JSON.parse(await readFile(join(root, '.git/stackforge-remote.json'))).id, 42);
  assert.equal((await publishProject(root, options, () => {}, command)).status, 'published');
  assert.equal(creations, 1);
  account = 'different-user';
  await assert.rejects(
    publishProject(root, options, () => {}, command),
    /GitHub account changed/i
  );
  assert.equal(pushes, 2);
});

test('publication refuses to write repository metadata or push after the project folder is replaced', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'stackforge-publish-swap-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const path = join(parent, base.name);
  await mkdir(join(path, '.git'), { recursive: true });
  const identity = directoryIdentity(await lstat(path, { bigint: true }));
  const verify = () => assertDirectoryIdentity(path, identity, 'Project folder was replaced.');
  const options = validateOptions({ ...base, parentDir: parent, commit: true, publish: true });
  const command = async (program, args) => {
    if (program === 'gh' && args.includes('user')) return 'test-owner';
    if (program === 'gh' && args.includes('user/repos')) {
      await rename(path, join(parent, 'original'));
      await mkdir(join(path, '.git'), { recursive: true });
      return JSON.stringify({ id: 42, full_name: 'test-owner/test-project', private: true });
    }
    assert.fail('No command may run against the replacement.');
  };
  await assert.rejects(
    publishProject(path, options, () => {}, command, verify),
    /folder was replaced/
  );
  assert.deepEqual(await readdir(join(path, '.git')), []);
});

test('a remote publication failure preserves the complete local project', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'stackforge-remote-fail-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const result = await generateProject(
    {
      ...base,
      parentDir: parent,
      commit: true,
      publish: true,
      authorName: 'Example',
      authorEmail: 'example@example.com'
    },
    () => {},
    {
      fetchImpl: async () => new Response('{"version":"1.2.3"}'),
      run: async command => {
        if (command === 'gh') throw new Error('remote unavailable');
        return '';
      }
    }
  );
  assert.equal(result.remote.status, 'failed');
  assert.equal((await stat(join(result.path, 'README.md'))).isFile(), true);
});

test('HTTP checks protect writes, block generation on errors and retry publication against the saved job path', async t => {
  const parentDir = await mkdtemp(join(tmpdir(), 'stackforge-publish-http-'));
  t.after(() => rm(parentDir, { recursive: true, force: true }));
  const path = join(parentDir, base.name);
  let canCreate = false,
    generated = 0,
    pushedPath;
  const server = createApp({
    stateDir: false,
    check: async () => ({ canCreate, checks: [] }),
    generate: async (_options, _report, { checkpoint }) => {
      generated++;
      await mkdir(path);
      checkpoint.folderIdentity = directoryIdentity(await lstat(path, { bigint: true }));
      return { path, commands: [], remote: { status: 'failed', error: 'offline' } };
    },
    publish: async (path, _options, _report, { verifyProject }) => {
      await verifyProject();
      pushedPath = path;
      return { status: 'published', url: 'https://github.com/test-owner/test-project' };
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const state = await (await fetch(origin + '/api/state')).json();
  const headers = { 'Content-Type': 'application/json', 'X-StackForge-Token': state.token };
  const post = (path, input, h = headers) =>
    fetch(origin + path, { method: 'POST', headers: h, body: JSON.stringify(input) });
  assert.equal((await post('/api/checks', base, { ...headers, 'X-StackForge-Token': 'wrong' })).status, 403);
  const blocked = await post('/api/projects', base);
  assert.equal(blocked.status, 202);
  const blockedId = (await blocked.json()).id;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await (await fetch(origin + '/api/jobs/' + blockedId)).json()).status, 'failed');
  assert.equal(generated, 0);
  canCreate = true;
  const accepted = await post('/api/projects', { ...base, parentDir, commit: true, publish: true });
  const { id } = await accepted.json();
  await server.jobs.executions.get(id);
  assert.equal((await post(`/api/jobs/${id}/publish`, { path: '/untrusted/input' })).status, 202);
  await server.jobs.executions.get(id);
  assert.equal(pushedPath, path);
  assert.equal((await post(`/api/jobs/${id}/publish`, {})).status, 400);
});
