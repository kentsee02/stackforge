import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [baselineDir, candidateDir = fileURLToPath(new URL('../..', import.meta.url))] = process.argv.slice(2);
if (!baselineDir)
  throw new Error(
    'Usage: node --experimental-sqlite scripts/integration/workspace-upgrade.mjs <previous source folder> [candidate source folder]'
  );

async function readVersion(directory) {
  return JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')).version;
}
const baseline = await realpath(baselineDir);
const candidate = await realpath(candidateDir);
assert.notEqual(baseline, candidate);
const previousVersion = await readVersion(baseline);
const candidateVersion = await readVersion(candidate);
const temporary = await realpath(tmpdir());
const root = await realpath(await mkdtemp(join(temporary, 'stackforge-upgrade-')));
const oldState = join(root, 'previous-installation', '.stackforge');
const newState = join(root, 'candidate-installation', '.stackforge');
const projectDir = join(root, 'projects', 'upgrade-sample');
const databasePath = join(projectDir, 'prisma', 'sample.sqlite');

async function withApp(installation, state, version, check) {
  const { launch } = await import(pathToFileURL(resolve(installation, 'scripts/launcher.mjs')));
  const { server, url } = await launch({
    port: 0,
    directory: state,
    open: false,
    appOptions: { stateDir: join(state, 'jobs') }
  });
  try {
    const get = async route => {
      const response = await fetch(url + '/api/' + route);
      assert.equal(response.status, 200, route);
      return response.json();
    };
    assert.equal((await get('identity')).version, version);
    const { token } = await get('state');
    const post = async (route, body, status = 200) => {
      const response = await fetch(url + '/api/' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-StackForge-Token': token },
        body: JSON.stringify(body)
      });
      assert.equal(response.status, status, route);
      return response.json();
    };
    return await check({ get, post });
  } finally {
    await server.shutdownTasks();
    await new Promise((done, fail) => server.close(error => (error ? fail(error) : done())));
  }
}

async function until(read, predicate, label) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await read();
    if (predicate(value)) return value;
    await delay(100);
  }
  assert.fail(label);
}

try {
  await mkdir(dirname(databasePath), { recursive: true });
  await writeFile(
    join(projectDir, 'package.json'),
    JSON.stringify({
      name: 'upgrade-sample',
      scripts: { start: 'node server.cjs', test: 'node --version' }
    })
  );
  await writeFile(
    join(projectDir, 'server.cjs'),
    [
      "const { createServer } = require('node:http');",
      "createServer((_, response) => response.end('upgrade sample')).listen(0, '127.0.0.1');",
      "console.log('upgrade sample started');"
    ].join('\n')
  );
  await writeFile(
    join(projectDir, 'prisma', 'schema.prisma'),
    'datasource main { provider = "sqlite" url = "file:./sample.sqlite" }\n'
  );
  const sqlite = new DatabaseSync(databasePath);
  try {
    sqlite.exec("CREATE TABLE notes (message TEXT); INSERT INTO notes VALUES ('before upgrade')");
  } finally {
    sqlite.close();
  }
  const databaseBytes = await readFile(databasePath);
  const preferences = { rememberDirectory: true, directory: dirname(projectDir) };
  const service = { name: 'Sample', directory: '.', command: 'node server.cjs', kind: '', openPath: '' };
  const saved = await withApp(baseline, oldState, previousVersion, async ({ get, post }) => {
    await post('preferences', preferences);
    const { id } = await post('projects/import', { path: projectDir }, 201);
    const route = 'projects/' + id;
    await post(route + '/startup', { services: [service] });
    const { checks } = await get(route + '/checks');
    await post(route + '/run-check', { check: checks.find(check => check.name === 'test').id }, 202);
    const activity = await until(
      () => get(route + '/activity'),
      result => result.entries.some(entry => entry.action === 'check-test' && entry.status === 'succeeded'),
      'The baseline check did not finish.'
    );
    const database = await get(route + '/database-discovery');
    const binding = database.bindings.find(item => item.instance.path === 'prisma/sample.sqlite');
    assert.ok(binding, 'The baseline did not bind the SQLite file.');
    const { projects } = await get('projects?logs=' + id);
    return {
      id,
      route,
      bindingId: binding.id,
      startup: projects.find(project => project.id === id).startupServices,
      activity: activity.entries[0]
    };
  });
  await cp(oldState, newState, { recursive: true, errorOnExist: true, force: false });
  const projectBytes = await readFile(join(oldState, 'projects.json'));
  const settingsBytes = await readFile(join(oldState, 'settings.json'));
  const registryBytes = await readFile(join(oldState, 'databases.json'));

  async function verify({ get, post }) {
    assert.deepEqual((await get('state')).preferences, {
      ...preferences,
      recentDirectories: [preferences.directory]
    });
    const readProject = async () =>
      (await get('projects?logs=' + saved.id)).projects.find(project => project.id === saved.id);
    const project = await readProject();
    assert.equal(project.path, projectDir);
    assert.deepEqual(project.startupServices, saved.startup);
    assert.deepEqual((await get(saved.route + '/activity')).entries[0], saved.activity);
    const discovery = await get(saved.route + '/database-discovery');
    assert.equal(
      discovery.bindings.find(item => item.instance.path === 'prisma/sample.sqlite')?.id,
      saved.bindingId
    );
    const inspection = await post(saved.route + '/database-sqlite-inspect', { bindingId: saved.bindingId });
    assert.ok(inspection.details.objects.some(item => item.name === 'notes'));
    await post(saved.route + '/start', {}, 202);
    await until(
      readProject,
      current => current.status === 'running' && current.log?.includes('upgrade sample started'),
      'The saved service did not start.'
    );
    await post(saved.route + '/stop', {}, 202);
    await until(readProject, current => current.status === 'stopped', 'The saved service did not stop.');
  }

  await withApp(candidate, newState, candidateVersion, async api => {
    await verify(api);
    await api.post('preferences', { rememberDirectory: false });
  });
  assert.deepEqual(await readFile(join(oldState, 'projects.json')), projectBytes);
  assert.deepEqual(await readFile(join(oldState, 'settings.json')), settingsBytes);
  assert.deepEqual(await readFile(join(oldState, 'databases.json')), registryBytes);
  await withApp(baseline, oldState, previousVersion, verify);
  assert.deepEqual(await readFile(databasePath), databaseBytes);
  console.log(
    `Verified ${previousVersion} → ${candidateVersion} → ${previousVersion}: settings, project identity, startup, task history, and real SQLite binding.`
  );
} finally {
  if (dirname(root) === temporary && basename(root).startsWith('stackforge-upgrade-')) {
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
}
