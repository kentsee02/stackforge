import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { localOllama } from '../../src/ai/local-model.mjs';
import { createApp } from '../../src/http/server.mjs';
import { ProjectRuntime } from '../../src/projects/project-runtime.mjs';
import { Settings } from '../../src/platform/settings.mjs';

test('local AI reviews diagnostics, validates stacks and returns only detected startup IDs', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'stackforge-ai-test-'));
  await writeFile(
    join(folder, 'package.json'),
    JSON.stringify({
      name: 'workspace-canary',
      packageManager: 'npm@11.0.0',
      scripts: { dev: 'vite', start: 'node fixture.cjs' },
      dependencies: { vite: '1.0.0' }
    })
  );
  await writeFile(join(folder, '.env'), 'SECRET_PRIVATE=environment-canary\n');
  const calls = [];
  const model = (name, detail = {}) => ({ name, size: 100, details: { format: 'gguf' }, ...detail });
  let tags = [model('test-model:local'), model('test-model:cloud'), model('alias:local')];
  const provider = createServer(async (req, res) => {
    const reply = value => res.end(JSON.stringify(value));
    if (req.url === '/api/tags') return tags ? reply({ models: tags }) : res.writeHead(503).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    if (req.url === '/api/show')
      return reply({
        details: { format: 'gguf' },
        capabilities: ['completion'],
        ...(body.model === 'alias:local' && { remote_host: 'https://somewhere.example' })
      });
    const input = JSON.parse(body.messages[1].content);
    calls.push({ path: req.url, body, input });
    const result = input.report
      ? { summary: 'The database URL is missing.', evidence: ['DATABASE_URL is missing'], questions: [] }
      : input.brief
        ? {
            suggestions: [
              { frontend: 'none', backend: 'none', database: 'mysql', reason: 'Incompatible' },
              { frontend: 'vue', backend: 'express', database: 'sqlite', reason: 'Runs locally' }
            ]
          }
        : {
            suggestions: [
              { id: 999, reason: 'Invalid index' },
              { id: 0, reason: 'Vite development server' },
              { id: 1, reason: 'Same group' }
            ]
          };
    reply({ done: true, message: { content: JSON.stringify(result) } });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const runtime = new ProjectRuntime();
  runtime.status = () => ({ status: 'failed', diagnostic: 'databaseUrl', log: 'raw-process-canary' });
  const settingsFile = join(folder, 'settings.json');
  const app = createApp({
    stateDir: false,
    settingsFile,
    localModel: localOllama(provider.address().port),
    runtime,
    inspectEnvironment: async () => ({ tools: [] })
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    await app.shutdownTasks();
    await Promise.all([app, provider].map(server => new Promise(resolve => server.close(resolve))));
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  });
  const origin = 'http://127.0.0.1:' + app.address().port + '/api/';
  const get = async path => (await fetch(origin + path)).json();
  const { token } = await get('state');
  const post = (path, data, headers) =>
    fetch(origin + path, {
      method: 'POST',
      body: JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', 'X-StackForge-Token': token, ...headers }
    });
  const ask = (kind, data) => post('ai/' + kind, { locale: 'zh-CN', ...data });
  assert.deepEqual((await get('ai/models')).models, ['alias:local', 'test-model:local']);
  assert.deepEqual(await get('ai/settings'), { model: null, status: 'unconfigured' });
  assert.equal((await post('ai/stack', { brief: 'Example' }, { 'X-StackForge-Token': 'invalid' })).status, 403);
  assert.equal((await ask('stack', { brief: 'Example', model: 'test-model:local' })).status, 409);
  assert.equal(
    (await post('ai/settings', { model: 'test-model:local' }, { 'X-StackForge-Token': 'invalid' })).status,
    403
  );
  assert.equal((await post('ai/settings', { model: 'alias:local' })).status, 409);
  assert.equal((await post('ai/settings', { model: 'test-model:cloud' })).status, 409);
  assert.equal(calls.length, 0);
  assert.equal((await post('ai/settings', { model: 'test-model:local' })).status, 200);
  assert.deepEqual(await get('ai/settings'), { model: 'test-model:local', status: 'ready' });
  assert.equal((await post('preferences', { rememberDirectory: false })).status, 200);
  const persisted = new Settings(settingsFile);
  await persisted.ready;
  assert.deepEqual(persisted.value, {
    aiModel: 'test-model:local',
    rememberDirectory: false,
    recentDirectories: []
  });

  const registered = await post('projects/import', { path: folder });
  assert.equal(registered.status, 201);
  const project = await registered.json();
  const endpoint = 'projects/' + project.id;
  assert.equal((await ask('diagnosis', { reviewId: 'unreviewed' })).status, 409);
  const { report, aiReview } = await (await post(endpoint + '/diagnostic-report', { source: 'startup' })).json();
  const response = await ask('diagnosis', { reviewId: aiReview, report: 'unapproved-payload-canary' });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).actions, ['database', 'startup']);
  assert.equal(calls[0].input.report, report);
  assert.equal(calls[0].input.language, 'Simplified Chinese');
  assert.match(calls[0].body.messages[0].content, /Simplified Chinese/);
  assert.doesNotMatch(JSON.stringify(calls[0]), /canary/);

  const stack = await (await ask('stack', { brief: 'Local booking app', model: 'alias:local' })).json();
  assert.deepEqual(stack.suggestions, [
    {
      frontend: 'vue',
      backend: 'express',
      database: 'sqlite',
      reason: 'Runs locally',
      requirements: ['Node.js 22.12+']
    }
  ]);
  assert.equal(calls[1].body.format.type, 'object');
  assert.equal(calls[1].input.catalog.database.find(item => item.id === 'postgres').requiresDocker, true);
  const { aiReview: startupReview, ...detected } = await get(endpoint + '/startup-suggestions?ai=1');
  assert.ok(startupReview);
  assert.deepEqual(await get(endpoint + '/startup-suggestions'), detected);
  assert.equal(detected.groups[0].choices.length, 2);
  const draft = await (await ask('startup', { reviewId: startupReview })).json();
  assert.deepEqual(draft.suggestions, [{ groupIndex: 0, choiceIndex: 0, reason: 'Vite development server' }]);
  assert.doesNotMatch(JSON.stringify(calls[2].input), /fixture\.cjs|command|canary/);
  assert.equal((await get('projects')).projects[0].hasStartup, false);
  assert.equal(
    calls.every(
      ({ path, body }) =>
        path === '/api/chat' &&
        body.model === 'test-model:local' &&
        body.stream === false &&
        body.tools === undefined
    ),
    true
  );
  tags = [];
  assert.deepEqual(await get('ai/settings?models=1'), {
    model: 'test-model:local',
    status: 'missing',
    models: []
  });
  assert.equal((await ask('stack', { brief: 'Example' })).status, 409);
  tags = undefined;
  assert.deepEqual(await get('ai/settings?models=1'), {
    model: 'test-model:local',
    status: 'offline',
    models: []
  });
  assert.equal((await post('ai/settings', { model: null })).status, 200);
  assert.deepEqual(await get('ai/settings'), { model: null, status: 'unconfigured' });
  assert.equal((await get('state')).preferences.rememberDirectory, false);
});

test('localOllama preserves AbortError when a chat request is cancelled', async t => {
  const provider = createServer(async (req, res) => {
    if (req.url === '/api/tags') {
      return res.end(
        JSON.stringify({ models: [{ name: 'test-model:local', size: 100, details: { format: 'gguf' } }] })
      );
    }
    if (req.url === '/api/show') {
      return res.end(JSON.stringify({ details: { format: 'gguf' }, capabilities: ['completion'] }));
    }
    // Leave /api/chat pending until the client aborts.
    req.on('close', () => {
      if (!res.writableEnded) res.destroy();
    });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(() => {
    const done = new Promise(resolve => provider.close(resolve));
    provider.closeIdleConnections?.();
    return done;
  });

  const client = localOllama(provider.address().port);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(
    client.ask('test-model:local', 'system', { hello: 'world' }, { type: 'object' }, controller.signal),
    { name: 'AbortError' }
  );
});
