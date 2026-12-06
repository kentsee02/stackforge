import assert from 'node:assert/strict';
import { access, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { run } from '../../src/platform/process.mjs';

const [directory, tag] = process.argv.slice(2);
if (!directory || !/^v\d+\.\d+\.\d+$/.test(tag ?? '')) {
  throw new Error('Usage: node scripts/integration/release-zip.mjs <clean extracted source folder> <version tag>');
}
const archive = await realpath(directory);
const version = tag.slice(1);
assert.equal(JSON.parse(await readFile(join(archive, 'package.json'), 'utf8')).version, version);
await assert.rejects(access(join(archive, '.stackforge')), { code: 'ENOENT' });
await assert.rejects(access(join(archive, 'node_modules')), { code: 'ENOENT' });

const windows = process.platform === 'win32';
const command = windows ? (process.env.ComSpec ?? 'cmd.exe') : 'npm';
const args = windows ? ['/d', '/c', '"Start StackForge.cmd"'] : ['run', 'launch'];
const controller = new AbortController();
let output = '';
let ready;
const dashboard = new Promise(resolve => {
  ready = resolve;
});
const launcher = run(command, args, {
  cwd: archive,
  signal: controller.signal,
  timeout: 45000,
  windowsVerbatimArguments: windows,
  env: {
    ...process.env,
    PORT: '0',
    STACKFORGE_NO_BROWSER: '1',
    STACKFORGE_PROJECTS_DIR: join(archive, 'smoke-projects')
  },
  log(chunk) {
    output = (output + chunk).slice(-4000);
    const url = output.match(/(http:\/\/127\.0\.0\.1:\d+\/dashboard)\r?\n/)?.[1];
    if (url) ready(url);
  }
});

try {
  const address = await Promise.race([
    dashboard,
    launcher.then(() => assert.fail('The launcher exited before printing its dashboard URL.'))
  ]);
  const origin = new URL(address).origin;
  async function read(path) {
    const response = await fetch(origin + path, { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200, path);
    return response;
  }
  const identity = await (await read('/api/identity')).json();
  assert.equal(identity.application, 'stackforge-local');
  assert.equal(identity.version, version);
  const html = await (await read('/dashboard')).text();
  assert.match(html, /<h1[^>]*>Dashboard<\/h1>/);
  assert.match(html, /src="\/dashboard\.js"/);
  assert.match(html, /href="\/style\.css"/);
  await Promise.all(['/dashboard.js', '/style.css', '/dashboard/styles.css'].map(read));
  const overview = await (await read('/api/dashboard')).json();
  assert.deepEqual(overview.projects, { total: 0, running: 0, rows: [] });
  assert.equal(overview.tasks.unavailable, false);
  await assert.rejects(access(join(archive, 'node_modules')), { code: 'ENOENT' });
  console.log(
    `${tag}: clean ZIP launcher, dashboard and assets passed on ${process.platform} ${process.arch} with Node ${process.version}.`
  );
} catch (error) {
  if (output) console.error(output);
  throw error;
} finally {
  controller.abort();
  await launcher.catch(() => {});
}
