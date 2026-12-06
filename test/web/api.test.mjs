import test from 'node:test';
import assert from 'node:assert/strict';
import { post, writeResponse } from '../../public/shared/api.js';

test('JSON and archive writes share a token and refresh it after a rejected request', async t => {
  const origin = 'http://127.0.0.1:4310';
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL(origin) });
  t.after(() => {
    delete globalThis.location;
  });
  let activeToken = 'session-one';
  let stateRequests = 0;
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    const url = new URL(path, origin);
    if (url.pathname === '/api/state') {
      stateRequests++;
      return Response.json({ token: activeToken });
    }
    const headers = new Headers(options.headers);
    assert.equal(options.redirect, 'error');
    writes.push({
      path: url.pathname,
      type: headers.get('Content-Type'),
      token: headers.get('X-StackForge-Token'),
      binding: headers.get('X-StackForge-Binding'),
      body: options.body
    });
    if (headers.get('X-StackForge-Token') !== activeToken) {
      return Response.json(
        { error: 'Refresh the local page.' },
        {
          status: 403,
          headers: { 'X-StackForge-Write-Token': 'refresh' }
        }
      );
    }
    if (url.pathname === '/api/denied') {
      return Response.json({ error: 'Write denied.' }, { status: 403 });
    }
    if (url.pathname === '/api/review') {
      return Response.json({ error: 'The project changed.', diagnostic: 'directory' }, { status: 409 });
    }
    return Response.json({ requested: true });
  });

  const [first, second] = await Promise.all([post('/api/first'), post('/api/second')]);
  assert.deepEqual(first, second);
  assert.equal(stateRequests, 1);
  const archive = new Blob(['verified archive']);
  await writeResponse('/api/archive', {
    body: archive,
    headers: { 'Content-Type': 'application/octet-stream', 'X-StackForge-Binding': 'binding-id' }
  });
  assert.deepEqual(writes.at(-1), {
    path: '/api/archive',
    type: 'application/octet-stream',
    token: 'session-one',
    binding: 'binding-id',
    body: archive
  });
  assert.equal(stateRequests, 1);

  activeToken = 'session-two';
  assert.deepEqual(await post('/api/first'), { requested: true });
  assert.deepEqual(
    writes.filter(write => write.path === '/api/first').map(write => write.token),
    ['session-one', 'session-one', 'session-two']
  );
  assert.equal(stateRequests, 2);
  await assert.rejects(post('/api/review'), { status: 409, diagnostic: 'directory' });
  await assert.rejects(post('/api/denied'), { status: 403, message: 'Write denied.' });
  assert.equal(writes.filter(write => write.path === '/api/denied').length, 1);

  const sent = writes.length;
  await assert.rejects(post('/api/first', {}, 5000, AbortSignal.abort()), { name: 'AbortError' });
  await assert.rejects(post('https://example.invalid/api/first'), { name: 'TypeError' });
  assert.equal(writes.length, sent);
});
