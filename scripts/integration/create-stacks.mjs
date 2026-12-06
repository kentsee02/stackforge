import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, mkdir, mkdtemp, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../../src/http/server.mjs';
import { maven, npm, run } from '../../src/platform/process.mjs';
import { composeDatabase } from '../../src/generation/catalog.mjs';
import { cloneGithub } from '../../src/projects/project-clone.mjs';
import {
  sqlServerContainerQuery,
  sqlServerDevelopment,
  sqlServerImage
} from '../../src/database/docker/sql-server-development.mjs';

const cases = {
  'fastapi-api': { frontend: 'none', backend: 'fastapi', database: 'none' },
  'fastapi-postgres': { frontend: 'react', backend: 'fastapi', database: 'postgres' },
  'fastapi-mysql': { frontend: 'vue', backend: 'fastapi', database: 'mysql' },
  'fastapi-sqlite': { frontend: 'vue', backend: 'fastapi', database: 'sqlite' },
  'fastapi-sqlserver': { frontend: 'vue', backend: 'fastapi', database: 'sqlserver' },
  'aspnet-api': { frontend: 'none', backend: 'aspnet', database: 'none' },
  'aspnet-sqlserver': { frontend: 'react', backend: 'aspnet', database: 'sqlserver' },
  'aspnet-postgres': { frontend: 'react', backend: 'aspnet', database: 'postgres' },
  'aspnet-mysql': { frontend: 'none', backend: 'aspnet', database: 'mysql' },
  'aspnet-sqlite': { frontend: 'vue', backend: 'aspnet', database: 'sqlite' },
  'spring-sqlite': { frontend: 'react', backend: 'spring', database: 'sqlite' },
  'express-sqlite': { frontend: 'none', backend: 'express', database: 'sqlite' },
  'nestjs-sqlite': { frontend: 'vue', backend: 'nestjs', database: 'sqlite' },
  'spring-sqlserver': { frontend: 'react', backend: 'spring', database: 'sqlserver' },
  'express-sqlserver': { frontend: 'none', backend: 'express', database: 'sqlserver' },
  'nestjs-sqlserver': { frontend: 'vue', backend: 'nestjs', database: 'sqlserver' },
  'compose-sqlserver-archive': { frontend: 'none', backend: 'express', database: 'sqlserver' },
  'task-list': { frontend: 'vue', backend: 'express', database: 'sqlite', starter: 'task-list' },
  'prepare-clone': { frontend: 'none', backend: 'express', database: 'postgres' }
};
const requested = process.argv.slice(2);
if (!requested.length || requested.some(name => !Object.hasOwn(cases, name))) {
  throw new Error('Choose one or more cases: ' + Object.keys(cases).join(', '));
}
const fixtures = resolve('work', 'create-stacks');
await mkdir(fixtures, { recursive: true });
const root = await realpath(await mkdtemp(join(fixtures, 'Run with spaces ')));
let sourceRepo;
const app = createApp({
  stateDir: join(root, 'workspace', 'jobs'),
  clone: (repository, parent, options) =>
    cloneGithub(repository, parent, {
      ...options,
      command: (_, args, config) => {
        assert.ok(sourceRepo);
        return run('git', ['clone', '--', sourceRepo, args.at(-1)], config);
      }
    })
});
app.listen(0, '127.0.0.1');
await once(app, 'listening');
const origin = 'http://127.0.0.1:' + app.address().port;

async function get(path) {
  const response = await fetch(origin + '/api/' + path);
  const body = await response.json();
  assert.equal(response.status, 200, path + ' ' + (body.error ?? ''));
  return body;
}
const { token } = await get('state');
async function post(path, body, status) {
  const response = await fetch(origin + '/api/' + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-StackForge-Token': token
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000)
  });
  const data = await response.json();
  assert.equal(response.status, status, path + ' ' + (data.error ?? ''));
  return data;
}

async function freePorts(names) {
  const listeners = [];
  try {
    const ports = {};
    for (const name of names) {
      const listener = createServer().listen(0, '127.0.0.1');
      await once(listener, 'listening');
      listeners.push(listener);
      ports[name] = listener.address().port;
    }
    return ports;
  } finally {
    await Promise.all(listeners.map(listener => new Promise(done => listener.close(done))));
  }
}

async function until(callback, label, timeout = 240000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const outcome = await callback();
    if (outcome) return outcome;
    await delay(400);
  }
  throw new Error(label);
}

async function exerciseInstallRecovery(route, path, readProject) {
  const manifestPath = join(path, 'package.json');
  const manifestText = await readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestText);
  const pauseScript = join(path, 'scripts', 'pause-install.mjs');
  const pauseMarker = join(path, 'scripts', 'install-paused');
  const uvicornEntry = (
    await run(
      'uv',
      ['run', '--no-sync', 'python', '-c', 'import uvicorn.__main__; print(uvicorn.__main__.__file__)'],
      { cwd: join(path, 'backend'), stdoutOnly: true }
    )
  ).trim();
  assert.ok(uvicornEntry.startsWith(join(path, 'backend', '.venv') + (process.platform === 'win32' ? '\\' : '/')));
  await writeFile(
    pauseScript,
    "import { writeFileSync } from 'node:fs'; writeFileSync('scripts/install-paused', ''); setInterval(() => {}, 1000);\n"
  );
  manifest.scripts.preinstall = 'node scripts/pause-install.mjs';
  await writeFile(manifestPath, JSON.stringify(manifest));
  try {
    await post(route + '/install', {}, 202);
    await until(
      () => stat(pauseMarker).catch(() => null),
      'npm did not enter the interruptible install script.',
      60000
    );
    await post(route + '/install-cancel', {}, 202);
    await until(
      async () => (await readProject()).dependencies?.status === 'cancelled',
      'Installation cancellation did not finish.',
      20000
    );
  } finally {
    await writeFile(manifestPath, manifestText);
    await unlink(pauseScript);
  }
  // Keep package metadata intact to exercise a package manager that would otherwise report up to date.
  const viteEntry = join(path, 'node_modules', 'vite', 'bin', 'vite.js');
  for (const entry of [viteEntry, uvicornEntry]) {
    assert.equal(await realpath(entry), entry);
    await unlink(entry);
  }
  await post(route + '/start', {}, 202);
  const failed = await until(
    async () => {
      const project = await readProject();
      return project.status === 'failed' && project;
    },
    'The broken dependencies did not prevent startup.',
    20000
  );
  assert.ok(['dependencies', 'pythonDependencies'].includes(failed.diagnostic), failed.log);
  await post(route + '/install', {}, 202);
  await until(async () => {
    const task = (await readProject()).dependencies;
    if (task?.status === 'failed') throw new Error(task.error + '\n' + task.log);
    return task?.status === 'succeeded';
  }, 'Dependency repair did not finish.');
  for (const entry of [viteEntry, uvicornEntry]) assert.ok((await stat(entry)).isFile());
  console.log('Verified cancellation and repair of incomplete npm and uv installs.');
}

async function exerciseSqlite(route, path, backend) {
  const source = {
    aspnet: 'backend/Api/appsettings.json',
    fastapi: 'backend/app/database.py',
    spring: 'backend/src/main/resources/application.properties',
    express: 'backend/src/sqlite.ts',
    nestjs: 'backend/src/sqlite.ts'
  }[backend];
  const { bindings, requirements } = await get(route + '/database-discovery');
  const declared = requirements.find(item => item.path === 'backend/data/app.sqlite' && item.source === source);
  assert.ok(declared, 'SQLite configuration discovered in ' + source);
  const file = bindings.find(item => item.requirementId === declared.id);
  assert.ok(file);
  const inspection = await post(route + '/database-sqlite-inspect', { bindingId: file.id }, 200);
  assert.ok(inspection.details.objects.some(object => object.name === 'notes'));
  const sqlitePath = join(path, file.instance.path);
  const query = code =>
    run(
      process.execPath,
      [
        '--experimental-sqlite',
        '--input-type=module',
        '-e',
        `
    import { DatabaseSync } from 'node:sqlite';
    const database = new DatabaseSync(process.argv[1]);
    try { ${code} } finally { database.close(); }
  `,
        sqlitePath
      ],
      { stdoutOnly: true }
    );
  await query(`database.prepare('INSERT INTO notes (body) VALUES (?)').run('archive test');`);
  if (backend === 'express') {
    await query(`
      database.exec('BEGIN');
      for (let i = 0; i < 256; i++) database.exec('CREATE TABLE sample_' + i + ' (value TEXT)');
      database.exec('COMMIT');
    `);
  }
  const endpoint = origin + '/api/' + route + '/database-archive';
  const headers = { 'X-StackForge-Token': token, 'X-StackForge-Binding': file.id };
  const backup = await fetch(endpoint, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: '{}'
  });
  assert.equal(backup.status, 200);
  const bytes = Buffer.from(await backup.arrayBuffer());
  await rename(sqlitePath, join(path, 'backend/data/original.sqlite'));
  const uploadHeaders = { ...headers, 'Content-Type': 'application/octet-stream' };
  const preview = await fetch(endpoint + '/preview', { method: 'POST', headers: uploadHeaders, body: bytes });
  assert.equal(preview.status, 200, await preview.clone().text());
  const plan = await preview.json();
  assert.equal(plan.name, file.instance.path);
  const restored = await fetch(endpoint + '/restore', {
    method: 'POST',
    headers: {
      ...uploadHeaders,
      'X-StackForge-Preview': plan.id,
      'X-StackForge-Target': Buffer.from(plan.name).toString('base64')
    },
    body: bytes
  });
  assert.equal(restored.status, 200, await restored.clone().text());
  const verified = await post(route + '/database-sqlite-inspect', { bindingId: file.id }, 200);
  assert.ok(verified.details.objects.some(object => object.name === 'notes'));
  if (backend === 'express') {
    assert.equal(verified.details.count, 257);
    assert.equal(verified.details.limited, true);
  }
  const row = await query(`console.log(database.prepare('SELECT body FROM notes').get().body);`);
  assert.equal(row.trim(), 'archive test');
}

async function exerciseClone(path) {
  sourceRepo = path;
  const clone = await post(
    'projects/clone',
    { repository: 'https://github.com/fixture/copied-project', parentDir: root },
    201
  );
  assert.equal(clone.canPrepareClone, true);
  const route = 'projects/' + clone.id;
  const envFile = join(clone.path, '.env');
  const readClone = async () =>
    (await get('projects?logs=' + clone.id)).projects.find(item => item.id === clone.id);
  let env;
  try {
    await assert.rejects(stat(envFile), { code: 'ENOENT' });
    const ports = await freePorts(['backend', 'database']);
    const taken = createServer().listen(ports.backend, '127.0.0.1');
    await once(taken, 'listening');
    try {
      await post(route + '/ports', { ports }, 200);
      assert.ok((await get(route + '/clone-prepare')).items.some(item => item.code === 'port-in-use'));
    } finally {
      await new Promise(done => taken.close(done));
    }
    const preview = await get(route + '/clone-prepare');
    assert.equal(preview.createEnvironment, true);
    assert.ok(!preview.items.some(item => item.status === 'attention'));
    const launcher = join(clone.path, 'scripts/dev.mjs');
    await appendFile(launcher, '\n// Updated after the first preparation review.\n');
    await post(route + '/prepare', { planId: preview.planId }, 400);
    await assert.rejects(stat(envFile), { code: 'ENOENT' });
    for (const attempt of [1, 2]) {
      const plan = await get(route + '/clone-prepare');
      assert.equal(plan.createEnvironment, attempt === 1);
      await post(route + '/prepare', { planId: plan.planId }, 202);
      await until(async () => {
        const project = await readClone();
        if (project.dependencies?.status === 'failed')
          throw new Error(project.dependencies.error + '\n' + project.log);
        return project.dependencies?.status === 'succeeded' && project.ready;
      }, 'Clone preparation did not finish.');
      assert.deepEqual(await (await fetch('http://127.0.0.1:' + ports.backend + '/api/db')).json(), {
        status: 'ok',
        database: 'postgres'
      });
      const current = await readFile(envFile, 'utf8');
      if (env) assert.equal(current, env);
      else {
        env = current;
        const original = await readFile(join(path, '.env'), 'utf8');
        for (const key of ['COMPOSE_PROJECT_NAME', 'DB_PASSWORD']) {
          const extract = contents => contents.match(new RegExp('^' + key + '=(.+)$', 'm'))?.[1];
          assert.ok(extract(current) && extract(current) !== extract(original));
        }
      }
      await post(route + '/stop', {}, 202);
      await until(async () => (await readClone()).status === 'stopped', 'Clone did not stop.');
    }
    console.log(
      'Verified fresh clone preparation, stale approval rejection, port conflicts, PostgreSQL, and unchanged configuration on retry.'
    );
  } finally {
    if ((await readClone()).status === 'running') await post(route + '/stop', {}, 202);
    if (await stat(envFile).catch(() => null))
      await run('docker', ['compose', 'down', '--volumes'], { cwd: clone.path, timeout: 120000 });
  }
}

async function exerciseSqlServerArchive(source, sourcePath) {
  const cli = (args, options) => run('docker', args, { stdoutOnly: true, ...options });
  const containerAt = async cwd => {
    const id = (await cli(['compose', 'ps', '--quiet', 'db'], { cwd })).trim();
    assert.match(id, /^[a-f\d]{64}$/);
    return id;
  };
  const query = (container, sql, database = 'app') => sqlServerContainerQuery(cli, container, database, sql);
  const archive = (route, operation, body, approval) =>
    fetch(`${origin}/api/${route}/database-archive${operation ? '/' + operation : ''}`, {
      method: 'POST',
      signal: AbortSignal.timeout(300000),
      headers: {
        'X-StackForge-Token': token,
        'Content-Type': body ? 'application/octet-stream' : 'application/json',
        ...(approval && {
          'X-StackForge-Preview': approval.id,
          'X-StackForge-Target': Buffer.from(approval.name).toString('base64')
        })
      },
      body: body ?? '{}'
    });
  const sourceId = await containerAt(sourcePath);
  await query(
    sourceId,
    "CREATE TABLE dbo.notes (body nvarchar(100)); INSERT dbo.notes VALUES (N'disposable backup row');"
  );
  const saved = await archive(source);
  assert.equal(saved.status, 200, saved.ok ? '' : await saved.text());
  const bytes = Buffer.from(await saved.arrayBuffer());
  assert.equal((await get(source + '/database?capabilities=1')).capabilities.restore, false);
  await post(source + '/database-stop', {}, 202);
  await until(async () => (await get(source + '/database')).status === 'stopped', 'Backup source did not stop.');

  const name = 'archive-target';
  const { id: jobId } = await post(
    'projects',
    {
      name,
      parentDir: root,
      frontend: 'none',
      backend: 'express',
      database: 'sqlserver',
      acceptSqlServerTerms: true,
      install: false,
      git: false
    },
    202
  );
  const { path } = await until(async () => {
    const job = await get('jobs/' + jobId);
    if (job.status === 'failed') throw new Error(job.error);
    return job.status === 'complete' && job.result;
  }, 'Restore target generation timed out.');
  const { id } = (await get('projects')).projects.find(item => item.name === name);
  const target = 'projects/' + id;
  const ports = await freePorts(['backend', 'database']);
  await post(target + '/ports', { ports }, 200);
  try {
    await post(target + '/database-start', {}, 202);
    await until(async () => {
      const project = (await get('projects?logs=' + id)).projects.find(item => item.id === id);
      if (project.databaseTask?.status === 'failed') throw new Error(project.databaseTask.error);
      return project.databaseTask?.status === 'succeeded';
    }, 'Restore container startup task did not finish.');
    await until(
      async () => (await get(target + '/database')).status === 'running',
      'Restore container did not start.'
    );
    const container = await containerAt(path);
    const { databaseId: key } = JSON.parse(await readFile(join(path, 'stackforge.json'), 'utf8'));
    const initialize = () => sqlServerDevelopment(cli, container, { key, name: 'app' }).initialize();
    await initialize();
    async function preview() {
      const response = await archive(target, 'preview', bytes);
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    }
    const first = await preview();
    // This is a disposable catalog in the isolated target container.
    await query(container, 'DROP DATABASE [app];', 'master');
    await initialize();
    const replaced = await archive(target, 'restore', bytes, first);
    assert.equal(replaced.status, 409, await replaced.text());
    const second = await preview();
    const mounts = JSON.parse(await cli(['inspect', '--format', '{{json .Mounts}}', container]));
    const volume = mounts.find(item => item.Destination === '/var/opt/mssql').Name;
    const user = await cli([
      'create',
      '--name',
      'stackforge-test-share-' + randomBytes(6).toString('hex'),
      '--mount',
      `type=volume,src=${volume},dst=/stackforge-test`,
      '--entrypoint',
      '/bin/true',
      sqlServerImage
    ]);
    try {
      const shared = await archive(target, 'restore', bytes, second);
      assert.equal(shared.status, 409);
      assert.match((await shared.json()).error, /shared/i);
    } finally {
      await cli(['rm', user.trim()]);
    }
    const approval = await preview();
    const restored = await archive(target, 'restore', bytes, approval);
    assert.equal(restored.status, 200, await restored.clone().text());
    assert.equal(
      (await query(container, 'SET NOCOUNT ON; SELECT body FROM dbo.notes;')).trim(),
      'disposable backup row'
    );
    assert.equal((await get(target + '/database?capabilities=1')).capabilities.backup, true);
    console.log(
      'Verified real SQL Server Compose backup and restore, including shared volume and changed catalog rejection.'
    );
  } finally {
    await cli(['compose', 'down', '--volumes'], { cwd: path, timeout: 120000 });
  }
}

async function exerciseTaskList(route, frontend, readProject) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: process.env.STACKFORGE_BROWSER_CHANNEL || undefined });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(frontend);
    await page.getByRole('heading', { name: 'Task list' }).waitFor();
    await page.getByLabel('New task').fill('Write acceptance tests');
    await page.getByRole('button', { name: 'Add task' }).click();
    await page.getByRole('button', { name: 'Edit Write acceptance tests' }).click();
    await page.getByLabel('Edit task').fill('Run acceptance tests');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Run acceptance tests' }).click();
    await page.locator('input[type="checkbox"]:checked').waitFor();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
    );
    await page.screenshot({ path: join(root, 'task-list-mobile.png') });
    await page.close();
    await post(route + '/stop', {}, 202);
    await until(async () => (await readProject()).status === 'stopped', 'Task list did not stop.');
    await post(route + '/start', {}, 202);
    await until(async () => (await readProject()).ready, 'Task list did not restart.');
    const reopened = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await reopened.goto(frontend);
    await reopened.locator('input[type="checkbox"]:checked').waitFor();
    await reopened.getByRole('button', { name: 'Delete Run acceptance tests' }).click();
    await reopened.getByText('No tasks yet.').waitFor();
    assert.deepEqual(await (await fetch(frontend + '/api/tasks')).json(), []);
    console.log(
      'Verified task creation, editing, completion, persistence after restart, and deletion from the generated frontend.'
    );
  } finally {
    await browser.close();
  }
}

try {
  for (const name of requested) {
    const options = cases[name];
    const withFrontend = options.frontend !== 'none';
    const withDatabase = options.database !== 'none';
    const withCompose = Boolean(composeDatabase(options.database));
    const { id: jobId } = await post(
      'projects',
      {
        ...options,
        name,
        parentDir: root,
        install: true,
        ...(options.database === 'sqlserver' && { acceptSqlServerTerms: true }),
        git: true,
        commit: true,
        authorName: 'StackForge QA',
        authorEmail: 'stackforge-qa@example.invalid'
      },
      202
    );
    const result = await until(async () => {
      const job = await get('jobs/' + jobId);
      if (job.status === 'failed')
        throw new Error([job.error, JSON.stringify(job.logs ?? []).slice(-3500)].join('\n'));
      return job.status === 'complete' && job.result;
    }, 'Creation timed out: ' + name);
    const project = (await get('projects')).projects.find(item => item.name === name);
    assert.ok(project);
    if (name === 'prepare-clone') {
      await exerciseClone(result.path);
      continue;
    }
    const route = 'projects/' + project.id;
    const ports = await freePorts([
      'backend',
      ...(withFrontend ? ['frontend'] : []),
      ...(withCompose ? ['database'] : [])
    ]);
    await post(route + '/ports', { ports }, 200);
    const tracked = (await run('git', ['ls-files'], { cwd: result.path, stdoutOnly: true })).split(/\r?\n/);
    assert.ok(tracked.every(path => !/^\.env$|(?:^|\/)\.venv\/|(?:^|\/)__pycache__\//.test(path)));
    if (options.backend === 'fastapi') assert.ok(tracked.includes('backend/uv.lock'));
    if (options.backend === 'aspnet') {
      assert.ok(tracked.includes('backend/Api/packages.lock.json'));
      assert.ok(tracked.includes('backend/Tests/packages.lock.json'));
      assert.ok(tracked.every(path => !/\/obj\/|\/bin\//.test(path)));
    }
    if (withCompose) assert.match(await readFile(join(result.path, 'compose.yaml'), 'utf8'), /127\.0\.0\.1:/);
    else assert.equal(Boolean(project.hasComposeDatabase), false);
    const readProject = async () =>
      (await get('projects?logs=' + project.id)).projects.find(item => item.id === project.id);
    if (name === 'fastapi-sqlite') await exerciseInstallRecovery(route, result.path, readProject);
    await npm(['run', 'build'], { cwd: result.path });
    await npm(['test'], { cwd: result.path });
    if (options.backend === 'spring')
      await maven(['-B', 'verify'], { cwd: join(result.path, 'backend'), timeout: 240000 });
    if (options.database === 'sqlite')
      await assert.rejects(stat(join(result.path, 'backend/data/app.sqlite')), { code: 'ENOENT' });
    const { checks } = await get(route + '/checks');
    assert.ok(checks.some(check => check.name === 'test'));
    try {
      await post(route + '/start', {}, 202);
      const ready = await until(async () => {
        const current = await readProject();
        if (current.status === 'failed') throw new Error(current.error + '\n' + current.log);
        return current.ready && current;
      }, 'Startup timed out: ' + name);
      const api = 'http://127.0.0.1:' + ports.backend;
      const rootUrl = withFrontend ? 'http://127.0.0.1:' + ports.frontend : api;
      assert.equal((await (await fetch(rootUrl + '/api/health')).json()).status, 'ok');
      if (['fastapi', 'aspnet'].includes(options.backend)) {
        const docs = await fetch(ready.services.backend.docsUrl);
        assert.equal(docs.status, 200);
        if (options.backend === 'fastapi') assert.match(await docs.text(), /swagger-ui/i);
        else assert.ok((await docs.json()).paths['/api/health']);
      }
      if (withDatabase) {
        const result = await until(
          async () => {
            const response = await fetch(rootUrl + '/api/db', { signal: AbortSignal.timeout(6000) });
            const body = await response.json();
            return response.ok && body;
          },
          'Database query did not become ready: ' + name,
          30000
        ).catch(async error => {
          throw new Error(error.message + '\n' + (await readProject()).log);
        });
        assert.deepEqual(result, { status: 'ok', database: options.database });
      } else {
        assert.equal((await fetch(api + '/api/db')).status, 404);
      }
      if (options.starter === 'task-list') await exerciseTaskList(route, rootUrl, readProject);
      await post(route + '/stop', {}, 202);
      await until(async () => (await readProject()).status === 'stopped', 'Stop timed out: ' + name, 20000);
      if (options.database === 'sqlserver') {
        const before = await get(route + '/database');
        assert.equal(before.status, 'running');
        await post(route + '/database-stop', {}, 202);
        await until(async () => (await get(route + '/database')).status === 'stopped', 'SQL Server did not stop.');
        const stopped = await get(route + '/database?capabilities=1');
        assert.equal(stopped.capabilities?.start, true, stopped.startHint);
        await post(route + '/database-start', {}, 202);
        await until(
          async () => {
            const current = await readProject();
            if (current.databaseTask?.status === 'failed') throw new Error(current.databaseTask.error);
            return (await get(route + '/database')).status === 'running';
          },
          'SQL Server did not restart.',
          90000
        );
        assert.equal((await get(route + '/database?logs=1')).status, 'running');
        if (name === 'compose-sqlserver-archive') await exerciseSqlServerArchive(route, result.path);
      }
      if (options.database === 'sqlite') {
        if (!options.starter) await exerciseSqlite(route, result.path, options.backend);
        assert.match(
          await run('git', ['check-ignore', 'backend/data/app.sqlite'], { cwd: result.path }),
          /app\.sqlite/
        );
      }
    } finally {
      // The fixture owns a unique generated Compose namespace and runs in an isolated directory.
      if (withCompose)
        await run('docker', ['compose', 'down', '--volumes'], { cwd: result.path, timeout: 120000 });
    }
    console.log(name + ': creation, dependency lock, build, tests, API, docs and managed start/stop passed.');
  }
} finally {
  await app.shutdownTasks();
  await new Promise(done => app.close(done));
}
