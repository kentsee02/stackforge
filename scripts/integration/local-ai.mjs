import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createApp } from '../../src/http/server.mjs';
import { ProjectRuntime } from '../../src/projects/project-runtime.mjs';

const model = process.argv[2];
assert.ok(model, 'Pass the name of an installed local Ollama model.');
const fixtures = resolve('work', 'ai-acceptance');
await mkdir(fixtures, { recursive: true });
const root = await mkdtemp(join(fixtures, 'workspace-'));
let server;
try {
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'example',
      packageManager: 'npm@11.0.0',
      scripts: { dev: 'vite --port 5173', start: 'vite preview --port 4173' },
      dependencies: { vite: '1.0.0' }
    })
  );
  const runtime = new ProjectRuntime();
  runtime.status = () => ({ status: 'failed', diagnostic: 'databaseUrl', log: 'DATABASE_URL is missing' });
  server = createApp({ runtime, stateDir: false, inspectEnvironment: async () => ({ tools: [] }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port + '/api/';
  async function json(path, options, status = 200) {
    const response = await fetch(origin + path, { ...options, signal: AbortSignal.timeout(195000) });
    const body = await response.json();
    assert.equal(response.status, status, path + ' ' + (body.error ?? ''));
    return body;
  }
  const { token } = await json('state');
  const post = (path, body, status) =>
    json(
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-StackForge-Token': token },
        body: JSON.stringify(body)
      },
      status
    );
  assert.ok((await json('ai/settings?models=1')).models.includes(model));
  assert.deepEqual(await post('ai/settings', { model }), { model });
  assert.deepEqual(await json('ai/settings'), { model, status: 'ready' });
  const { id } = await post('projects/import', { path: root }, 201);
  const route = 'projects/' + id;
  const { aiReview } = await post(route + '/diagnostic-report', { source: 'startup' });
  const failure = await post('ai/diagnosis', { reviewId: aiReview, locale: 'zh-CN' });
  assert.match(failure.summary, /\p{Script=Han}/u);
  assert.ok(failure.actions.includes('database'));
  console.log('Verified a Chinese failure explanation and the verified database action.');
  const stack = await post('ai/stack', {
    locale: 'en',
    brief: 'A local booking tool with Vue, Express, and SQLite. No Docker.'
  });
  assert.ok(stack.suggestions.length && stack.suggestions.every(item => item.reason && item.requirements.length));
  console.log('Verified an English stack suggestion from the live catalog.');
  const options = await json(route + '/startup-suggestions?ai=1');
  const draft = await post('ai/startup', { reviewId: options.aiReview, locale: 'en' });
  assert.ok(draft.suggestions.length);
  for (const suggestion of draft.suggestions)
    assert.ok(options.groups[suggestion.groupIndex]?.choices[suggestion.choiceIndex]);
  console.log('Verified a startup draft containing only detected choices.');
} finally {
  if (server) {
    await server.shutdownTasks();
    await new Promise(resolve => server.close(resolve));
  }
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
