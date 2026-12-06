import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readdir, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { createApp } from '../../src/http/server.mjs';
import { createScheduledChecks } from '../../src/projects/scheduled-checks.mjs';

test(
  'Tasks combines concurrent projects and generation, protects cancellation, and reloads terminal outcomes',
  { timeout: 45000 },
  async t => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-task-center-')));
    const stateDir = join(root, 'state', 'jobs');
    let app;
    async function open() {
      app = createApp({
        stateDir,
        check: async () => ({ canCreate: true }),
        generate: async (_, report, { signal }) => {
          report({ type: 'step', message: 'generation-output-canary', progress: 20 });
          await sleep(60000, undefined, { signal });
        }
      });
      app.listen(0, '127.0.0.1');
      await once(app, 'listening');
      const base = 'http://127.0.0.1:' + app.address().port;
      const get = async path => (await fetch(base + '/api/' + path)).json();
      const { token } = await get('state');
      return {
        get,
        post: (path, payload, key = token) =>
          fetch(base + '/api/' + path, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-stackforge-token': key
            },
            body: JSON.stringify(payload)
          })
      };
    }
    async function close() {
      if (!app) return;
      await app.shutdownTasks();
      await new Promise(resolve => app.close(resolve));
      app = undefined;
    }
    t.after(async () => {
      await close();
      await rm(root, { recursive: true, force: true });
    });
    const { get, post } = await open();

    async function loadProject(name) {
      const path = join(root, name);
      await mkdir(path);
      await writeFile(join(path, 'package.json'), JSON.stringify({ name, scripts: { test: 'node wait.mjs' } }));
      await writeFile(
        join(path, 'wait.mjs'),
        'console.log("check fixture started"); setTimeout(() => {}, 10000);'
      );
      const response = await post('projects/import', { path });
      assert.equal(response.status, 201);
      const { id } = await response.json();
      const { checks } = await get(`projects/${id}/checks`);
      return {
        id,
        async run({ waitForCommand = true } = {}) {
          assert.equal((await post(`projects/${id}/run-check`, { check: checks[0].id })).status, 202);
          if (!waitForCommand) return;
          for (let i = 0; i < 100; i++) {
            const { projects } = await get(`projects?logs=${id}`);
            if (projects.find(project => project.id === id)?.checkTask?.log.includes('check fixture started'))
              return;
            await sleep(50);
          }
          assert.fail('Check fixture did not start');
        }
      };
    }
    async function until(assertion) {
      for (let i = 0; i < 100; i++) {
        const view = await get('tasks');
        if (assertion(view)) return view;
        await sleep(50);
      }
      assert.fail('Task view did not reach the expected state');
    }
    const first = await loadProject('first-project');
    const second = await loadProject('second-project');
    await Promise.all([first.run(), second.run()]);
    const started = await post('projects', {
      name: 'generated-project',
      parentDir: root,
      frontend: 'vue',
      backend: 'none',
      database: 'none',
      install: false,
      git: false
    });
    assert.equal(started.status, 202);
    const { id: jobId } = await started.json();
    const { active } = await until(view => view.active.length === 3);
    const firstTask = active.find(task => task.projectId === first.id);
    const secondTask = active.find(task => task.projectId === second.id);
    const creation = active.find(task => task.jobId === jobId);
    assert.deepEqual(active.map(row => row.action).sort(), ['check-test', 'check-test', 'create-project']);
    assert.ok(active.every(row => row.canCancel));
    assert.doesNotMatch(JSON.stringify(active), /generation-output-canary|wait\.mjs|parentDir/);
    assert.equal((await post('tasks/cancel', { id: firstTask.id }, 'invalid')).status, 403);
    assert.equal((await post('tasks/cancel', { id: firstTask.id })).status, 202);
    await until(
      view =>
        view.active.length === 2 &&
        view.history.some(row => row.projectId === first.id && row.status === 'cancelled')
    );
    await first.run({ waitForCommand: false });
    const replaced = await until(
      view =>
        view.active.length === 3 && view.active.some(row => row.projectId === first.id && row.id !== firstTask.id)
    );
    const replacement = replaced.active.find(row => row.projectId === first.id);
    assert.equal((await post('tasks/cancel', { id: firstTask.id })).status, 409);
    assert.ok((await get('tasks')).active.some(row => row.id === replacement.id && row.canCancel));
    assert.equal((await post('tasks/cancel', { id: replacement.id })).status, 202);
    assert.equal((await post('tasks/cancel', { id: secondTask.id })).status, 202);
    assert.equal((await post('tasks/cancel', { id: creation.id })).status, 202);
    await until(view => !view.active.length && view.history.length === 4);
    assert.equal((await post(`jobs/${jobId}/retry`, {})).status, 202);
    const retried = (await until(view => view.active.some(row => row.jobId === jobId))).active.find(
      row => row.jobId === jobId
    );
    assert.notEqual(retried.id, creation.id);
    assert.equal((await post('tasks/cancel', { id: creation.id })).status, 409);
    assert.equal((await post('tasks/cancel', { id: retried.id })).status, 202);
    await until(
      view => !view.active.length && view.history.some(row => row.id === retried.id && row.status === 'cancelled')
    );
    await close();
    const { get: reloaded } = await open();
    const { active: after, history } = await reloaded('tasks');
    assert.deepEqual(after, []);
    assert.equal(history.length, 4);
    assert.ok(history.every(row => row.status === 'cancelled' && row.finishedAt));
    assert.equal(history.find(row => row.jobId === jobId).id, retried.id);
  }
);

test(
  'scheduled checks survive restart, claim once and revalidate the approved project',
  { timeout: 60000 },
  async t => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-scheduled-checks-')));
    const stateDir = join(root, 'state', 'jobs');
    const queue = join(root, 'state', 'scheduled-checks');
    const path = join(root, 'project');
    const apps = new Set();
    let clock = Date.now();
    async function open() {
      const app = createApp({ stateDir, scheduledCheckOptions: { now: () => clock, interval: 30 } });
      apps.add(app);
      app.listen(0, '127.0.0.1');
      await once(app, 'listening');
      const origin = 'http://127.0.0.1:' + app.address().port;
      const get = async route => (await fetch(origin + '/api/' + route)).json();
      const { token } = await get('state');
      return {
        app,
        get,
        async post(route, body, expected = 200, key = token) {
          const response = await fetch(origin + '/api/' + route, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-StackForge-Token': key },
            body: JSON.stringify(body)
          });
          const data = await response.json();
          assert.equal(response.status, expected, data.error);
          return data;
        }
      };
    }
    async function close(app) {
      await app.shutdownTasks();
      await new Promise(resolve => app.close(resolve));
      apps.delete(app);
    }
    t.after(async () => {
      for (const app of apps) await close(app);
      await rm(root, { recursive: true, force: true });
    });
    const manifest = (scripts = {}) =>
      writeFile(
        join(path, 'package.json'),
        JSON.stringify({
          name: 'check-project',
          scripts: { test: 'node test-run.mjs', build: 'node build-run.mjs', ...scripts }
        })
      );
    await mkdir(path);
    await manifest();
    await writeFile(
      join(path, 'test-run.mjs'),
      "import { appendFileSync } from 'node:fs'; appendFileSync('runs.txt', 'ran\\n');"
    );
    await writeFile(
      join(path, 'build-run.mjs'),
      "import { existsSync } from 'node:fs'; const timer = setInterval(() => { if (existsSync('release')) clearInterval(timer); }, 30);"
    );
    let session = await open();
    const { id: projectId } = await session.post('projects/import', { path }, 201);
    const route = 'tasks/schedule';
    const review = (expected = 200, runAt = new Date(clock + 60000).toISOString(), key) =>
      session.post(route, { mode: 'preview', projectId, checkId: 'root:test', runAt }, expected, key);
    const confirm = (preview, expected = 201) =>
      session.post(route, { mode: 'confirm', projectId, previewId: preview.previewId }, expected);
    const schedule = async () => confirm(await review());
    async function until(predicate) {
      for (let attempt = 0; attempt < 200; attempt++) {
        const snapshot = await session.get('tasks');
        if (predicate(snapshot)) return snapshot;
        await sleep(60);
      }
      assert.fail('Scheduled task did not reach the expected state');
    }
    const history = id =>
      until(view => view.history.some(item => item.id === id)).then(view =>
        view.history.find(item => item.id === id)
      );

    await review(403, undefined, 'invalid');
    await review(409, new Date(clock - 1).toISOString());
    const original = await review();
    assert.equal(original.script, 'node test-run.mjs');
    await manifest({ pretest: 'node --version' });
    assert.match((await confirm(original, 409)).error, /check changed/);
    await manifest();
    const preview = await review();
    const [first, duplicate] = await Promise.all([confirm(preview), confirm(preview)]);
    assert.equal(duplicate.id, first.id);
    const stored = await readFile(join(queue, first.id + '.waiting.json'), 'utf8');
    assert.doesNotMatch(stored, /node test-run|stackforge-scheduled-checks-/);
    await assert.rejects(readFile(join(path, 'runs.txt')), { code: 'ENOENT' });
    await close(session.app);

    session = await open();
    const other = await open();
    assert.equal((await session.get('tasks')).scheduled[0].id, first.id);
    clock += 60001;
    assert.equal((await history(first.id)).status, 'succeeded');
    assert.equal(await readFile(join(path, 'runs.txt'), 'utf8'), 'ran\n');
    await close(other.app);
    assert.ok((await session.get(`projects/${projectId}/activity`)).entries.some(item => item.id === first.id));

    const waiting = await schedule();
    await session.post(`projects/${projectId}/run-check`, { check: 'root:build' }, 202);
    clock += 60001;
    const busy = await until(
      view =>
        view.active.some(item => item.action === 'check-build') &&
        view.scheduled.some(item => item.id === waiting.id)
    );
    assert.equal(
      busy.history.some(item => item.id === waiting.id),
      false
    );
    await writeFile(join(path, 'release'), '');
    assert.equal((await history(waiting.id)).status, 'succeeded');
    assert.equal(await readFile(join(path, 'runs.txt'), 'utf8'), 'ran\nran\n');

    const cancelled = await schedule();
    assert.equal((await session.post('tasks/cancel', { id: cancelled.id }, 202)).cancelled, true);
    assert.equal((await history(cancelled.id)).status, 'cancelled');
    const changed = await schedule();
    await manifest({ posttest: 'node --version' });
    clock += 60001;
    assert.match((await history(changed.id)).reason, /check changed/);
    assert.equal(await readFile(join(path, 'runs.txt'), 'utf8'), 'ran\nran\n');

    const interrupted = await schedule();
    const child = spawn(process.execPath, ['-e', '']);
    await once(child, 'exit');
    await rename(
      join(queue, interrupted.id + '.waiting.json'),
      join(queue, `${interrupted.id}.${child.pid}.claimed.json`)
    );
    assert.match((await history(interrupted.id)).reason, /Interrupted scheduled check/);

    const interruptedBeforeDequeue = await schedule();
    const waitingFile = join(queue, interruptedBeforeDequeue.id + '.waiting.json');
    const record = JSON.parse(await readFile(waitingFile, 'utf8'));
    await writeFile(
      join(queue, interruptedBeforeDequeue.id + '.claimed.json'),
      JSON.stringify({ ...record, claimedBy: child.pid })
    );
    clock += 60001;
    assert.match((await history(interruptedBeforeDequeue.id)).reason, /Interrupted scheduled check/);
    await assert.rejects(readFile(waitingFile), { code: 'ENOENT' });
    assert.equal(await readFile(join(path, 'runs.txt'), 'utf8'), 'ran\nran\n');

    const replaced = await schedule();
    await rename(path, join(root, 'original-project'));
    await mkdir(path);
    await manifest();
    clock += 60001;
    assert.match((await history(replaced.id)).reason, /check changed/);
    await assert.rejects(readFile(join(path, 'runs.txt')), { code: 'ENOENT' });
  }
);

test('scheduled checks prune old finished files and clear storageError after a healthy tick', async t => {
  const queue = await mkdtemp(join(tmpdir(), 'stackforge-sched-prune-'));
  t.after(() => rm(queue, { recursive: true, force: true, maxRetries: 4 }));
  const projectId = randomUUID();
  let nowMs = 1_700_000_000_000;
  let readAllowed = true;
  const scheduler = createScheduledChecks({
    directory: queue,
    projects: () => [{ id: projectId, name: 'demo', path: queue }],
    prepare: async () => ({
      check: { command: 'npm test', directory: '.' },
      approval: 'a'.repeat(64)
    }),
    canDispatch: () => true,
    dispatch: async () => {},
    now: () => nowMs,
    interval: 25,
    finishedLimit: 3
  });

  const ids = [];
  for (let i = 0; i < 5; i++) {
    const id = randomUUID();
    ids.push(id);
    const finishedAt = new Date(nowMs + (i + 1) * 1000).toISOString();
    await writeFile(
      join(queue, `${id}.${Date.parse(finishedAt)}.finished.json`),
      JSON.stringify({
        version: 1,
        id,
        projectId,
        name: 'demo',
        checkId: 'root:test',
        approval: 'a'.repeat(64),
        runAt: new Date(nowMs).toISOString(),
        createdAt: new Date(nowMs).toISOString(),
        startedAt: new Date(nowMs).toISOString(),
        finishedAt,
        status: 'succeeded'
      })
    );
  }

  // Trigger a temporary write failure inside saveOutcome via a directory colliding with finished file target,
  // or cancel/dispatch against an unreadable waiting entry, then let a healthy tick recover.
  const waitingId = randomUUID();
  const waitingTime = new Date(nowMs + 10_000).toISOString();
  const finishedCollision = join(queue, `${waitingId}.${Date.parse(waitingTime)}.finished.json`);
  const record = {
    version: 1,
    id: waitingId,
    projectId,
    name: 'demo',
    checkId: 'root:test',
    approval: 'a'.repeat(64),
    runAt: waitingTime,
    createdAt: new Date(nowMs).toISOString()
  };
  await writeFile(join(queue, `${waitingId}.waiting.json`), JSON.stringify(record));
  await mkdir(finishedCollision);
  nowMs = Date.parse(waitingTime);
  assert.equal(await scheduler.cancel(waitingId), true);
  // Claim succeeded, finish failed on directory collision and moved into settling with storageError=true.
  assert.equal((await scheduler.snapshot()).unavailable, true);

  await rm(finishedCollision, { recursive: true, force: true });
  scheduler.start();
  t.after(() => scheduler.shutdown());

  const deadline = Date.now() + 3000;
  let state;
  while (Date.now() < deadline) {
    state = await scheduler.snapshot();
    if (!state.unavailable && (await readdir(queue)).filter(name => name.endsWith('.finished.json')).length === 3)
      break;
    await sleep(25);
  }
  assert.equal(readAllowed, true);
  assert.equal(state.unavailable, false);
  const kept = (await readdir(queue)).filter(name => name.endsWith('.finished.json'));
  assert.equal(kept.length, 3);
  assert.ok(kept.some(name => name.startsWith(waitingId + '.')));
  assert.ok(!kept.some(name => name.startsWith(ids[0] + '.')));
  assert.ok(!kept.some(name => name.startsWith(ids[1] + '.')));
});
