import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { createApp } from '../../src/http/server.mjs';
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

test('server logs redacted unexpected errors once per failure and runs shutdownTasks idempotently', async t => {
  let desktopShutdowns = 0;
  let runtimeShutdowns = 0;
  const app = createApp({
    stateDir: false,
    desktop: {
      capabilities: async () => ({ openFolder: false, openTerminal: false, vscode: false, pickDirectory: false }),
      pickDirectory: async () => '',
      openProject: async () => {},
      trashProject: async () => {},
      shutdown: () => {
        desktopShutdowns++;
      }
    },
    runtime: {
      status: () => ({ status: 'stopped' }),
      start: () => {},
      stop: () => {},
      shutdown: async () => {
        runtimeShutdowns++;
      }
    },
    inspectEnvironment: async () => {
      throw new Error('Unexpected failure with postgres://user:secret-password@127.0.0.1:5432/app');
    }
  });
  const logged = [];
  t.mock.method(console, 'error', line => logged.push(String(line)));
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => {
    const done = new Promise(resolve => app.close(resolve));
    app.closeIdleConnections?.();
    return done;
  });

  const response = await fetch(`http://127.0.0.1:${app.address().port}/api/environment`);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    error: 'StackForge could not complete this request. Try again.',
    code: 'INTERNAL_ERROR'
  });
  assert.equal(logged.length, 1);
  assert.match(logged[0], /Unhandled GET \/api\/environment/);
  assert.doesNotMatch(logged[0], /secret-password/);
  assert.match(logged[0], /\[redacted\]/);

  await Promise.all([app.shutdownTasks(), app.shutdownTasks()]);
  assert.equal(desktopShutdowns, 1);
  assert.equal(runtimeShutdowns, 1);
});

test('server validates write tokens in constant time across missing, mismatched-length, same-length, and valid tokens', async t => {
  const app = createApp({ stateDir: false });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    await app.shutdownTasks();
    const done = new Promise(resolve => app.close(resolve));
    app.closeIdleConnections?.();
    return done;
  });

  const base = `http://127.0.0.1:${app.address().port}`;
  const state = await (await fetch(base + '/api/state')).json();
  const validToken = state.token;
  const wrongSameLength = (validToken[0] === '0' ? '1' : '0') + validToken.slice(1);

  for (const candidate of [undefined, 'short-token', wrongSameLength]) {
    const response = await fetch(base + '/api/preferences', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(candidate !== undefined && { 'X-StackForge-Token': candidate })
      },
      body: JSON.stringify({ rememberDirectory: false })
    });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('x-stackforge-write-token'), 'refresh');
    await response.arrayBuffer();
  }

  const ok = await fetch(base + '/api/preferences', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-StackForge-Token': validToken
    },
    body: JSON.stringify({ rememberDirectory: false })
  });
  assert.equal(ok.status, 200);
  const saved = await ok.json();
  assert.equal(saved.rememberDirectory, false);
});

test('static assets return ETag headers, 304 on If-None-Match hits, and immutable cache headers for fonts', async t => {
  const app = createApp({ stateDir: false });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    await app.shutdownTasks();
    const done = new Promise(resolve => app.close(resolve));
    app.closeIdleConnections?.();
    return done;
  });

  const base = `http://127.0.0.1:${app.address().port}`;
  const first = await fetch(base + '/projects.js');
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.match(etag ?? '', /^"[A-Za-z0-9_-]+"$/);
  assert.equal(first.headers.get('cache-control'), 'no-cache');
  const firstBody = await first.text();
  assert.ok(firstBody.length > 0);

  for (const header of [etag, `W/${etag}`, `"other", ${etag}`, '*']) {
    const cached = await fetch(base + '/projects.js', { headers: { 'If-None-Match': header } });
    assert.equal(cached.status, 304, header);
    assert.equal(cached.headers.get('etag'), etag);
    assert.equal(cached.headers.get('cache-control'), 'no-cache');
    assert.equal(await cached.text(), '');
  }

  const stale = await fetch(base + '/projects.js', { headers: { 'If-None-Match': '"outdated"' } });
  assert.equal(stale.status, 200);
  assert.equal(await stale.text(), firstBody);

  const font = await fetch(base + '/plex-regular.ttf');
  assert.equal(font.status, 200);
  const fontTag = font.headers.get('etag');
  assert.ok(fontTag);
  assert.equal(font.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  await font.arrayBuffer();

  const cachedFont = await fetch(base + '/plex-regular.ttf', { headers: { 'If-None-Match': fontTag } });
  assert.equal(cachedFont.status, 304);
  assert.equal(cachedFont.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(await cachedFont.text(), '');
});

test('client disconnect mid-request body does not log an unhandled server error', async t => {
  const app = createApp({ stateDir: false });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    await app.shutdownTasks();
    const done = new Promise(resolve => app.close(resolve));
    app.closeIdleConnections?.();
    return done;
  });

  const logged = [];
  t.mock.method(console, 'error', line => logged.push(String(line)));
  const port = app.address().port;
  const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();

  await new Promise(resolve => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      method: 'POST',
      path: '/api/preferences',
      headers: {
        'Content-Type': 'application/json',
        'X-StackForge-Token': state.token,
        'Content-Length': '1024'
      }
    });
    req.once('close', resolve);
    req.once('error', () => {});
    req.write('{"rememberDirectory":');
    setTimeout(() => req.destroy(), 20);
  });
  await new Promise(resolve => setTimeout(resolve, 40));

  assert.deepEqual(logged, []);
});

test('STACKFORGE_DEV=1 bypasses asset memory caching while retaining ETag and 304 support', async t => {
  const previous = process.env.STACKFORGE_DEV;
  process.env.STACKFORGE_DEV = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.STACKFORGE_DEV;
    else process.env.STACKFORGE_DEV = previous;
  });

  const app = createApp({ stateDir: false });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    await app.shutdownTasks();
    const done = new Promise(resolve => app.close(resolve));
    app.closeIdleConnections?.();
    return done;
  });

  const base = `http://127.0.0.1:${app.address().port}`;
  const first = await fetch(base + '/tasks.js');
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.ok(etag);
  await first.arrayBuffer();

  const cached = await fetch(base + '/tasks.js', { headers: { 'If-None-Match': etag } });
  assert.equal(cached.status, 304);
  await cached.arrayBuffer();
});
