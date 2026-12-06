import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createApp } from '../../src/http/server.mjs';

test(
  'support reports keep diagnostic signals and omit arbitrary project data and log text',
  { timeout: 30000 },
  async t => {
    const temporary = await realpath(tmpdir());
    const root = await realpath(await mkdtemp(join(temporary, 'stackforge-support-test-')));
    const project = join(root, 'private-project-canary');
    const stateDir = join(root, 'workspace', 'jobs');
    const connection = 'postgresql://owner:db-password-canary@private-host-canary:5432/private-db';
    await mkdir(project);
    await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'private-project-canary' }));
    await writeFile(
      join(project, 'start.cjs'),
      [
        `console.error(${JSON.stringify('opaque-private-canary ' + project)});`,
        `console.error(${JSON.stringify('P1001: Could not connect to ' + connection)});`,
        'process.exitCode = 1;'
      ].join('\n')
    );
    await writeFile(
      join(project, 'install.cjs'),
      [
        'console.error("ERR_PNPM_OUTDATED_LOCKFILE package private-dependency-canary");',
        'console.error("npm error code ERESOLVE opaque-install-canary");',
        'process.exitCode = 1;'
      ].join('\n')
    );
    const app = createApp({
      stateDir,
      inspectEnvironment: async () => ({
        tools: [
          { id: 'node', status: 'available', version: '24.16.0+private-version-canary', path: project },
          { id: 'git', status: 'available', version: '2.60.0.windows.2', path: project },
          { id: 'not-a-requested-tool', status: 'available', version: '1.2.3', path: project }
        ]
      })
    });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    t.after(async () => {
      await app.shutdownTasks();
      await new Promise(resolve => app.close(resolve));
      if (dirname(root) === temporary && basename(root).startsWith('stackforge-support-test-')) {
        await rm(root, { recursive: true, force: true, maxRetries: 4 });
      }
    });
    const origin = 'http://127.0.0.1:' + app.address().port;
    const { token } = await (await fetch(origin + '/api/state')).json();
    const post = (route, payload, headers = {}) =>
      fetch(origin + '/api/projects/' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-StackForge-Token': token, ...headers },
        body: JSON.stringify(payload)
      });
    const imported = await post('import', { path: project });
    assert.equal(imported.status, 201);
    const { id } = await imported.json();
    assert.equal(
      (
        await post(id + '/startup', {
          services: [
            {
              name: 'private-service-canary',
              directory: '.',
              command: 'node start.cjs',
              installCommand: 'node install.cjs'
            }
          ]
        })
      ).status,
      200
    );
    const records = join(dirname(stateDir), 'projects.json');
    const original = await readFile(records);

    async function failed(select) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const { projects } = await (await fetch(origin + '/api/projects?logs=' + id)).json();
        const task = select(projects.find(project => project.id === id));
        if (task?.status === 'failed') return task;
        await delay(75);
      }
      assert.fail('The fixture process did not fail.');
    }
    assert.equal((await post(id + '/start', {})).status, 202);
    assert.match((await failed(project => project)).log, /opaque-private-canary/);
    assert.equal((await post(id + '/install', {})).status, 202);
    assert.match((await failed(project => project.dependencies)).log, /opaque-install-canary/);

    const endpoint = id + '/diagnostic-report';
    assert.equal((await post(endpoint, { source: 'unknown' })).status, 400);
    assert.equal((await post(endpoint, { source: 'startup' }, { 'X-StackForge-Token': 'invalid' })).status, 403);
    assert.equal((await post(endpoint, { source: 'startup' }, { Origin: 'https://example.invalid' })).status, 403);

    for (const [source, signal] of [
      ['startup', /Prisma could not connect to the database/],
      ['install', /Dependency lockfile is out of sync[\s\S]*npm error ERESOLVE/]
    ]) {
      const response = await post(endpoint, { source, text: 'private-payload-canary' });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const { report } = await response.json();
      assert.match(report, signal);
      assert.match(report, /folder-verified \(passed\)/);
      assert.match(report, /node 24\.16\.0 \(available\)/);
      assert.match(report, /git 2\.60\.0 \(available\)/);
      assert.doesNotMatch(report, /canary|postgresql:|start\.cjs|install\.cjs|not-a-requested-tool/);
      assert.ok(!report.includes(root));
    }
    assert.deepEqual(await readFile(records), original);
  }
);
