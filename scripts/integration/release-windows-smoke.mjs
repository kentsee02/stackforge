import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

assert.equal(process.platform, 'win32');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
const [archive, testTools, testRoot] = process.argv.slice(2);
const { chromium } = createRequire(join(testTools, 'package.json'))('playwright');
const packageFile = JSON.parse(await readFile(join(archive, 'package.json'), 'utf8'));
assert.equal(packageFile.version, '0.73.0');
await assert.rejects(access(join(archive, 'node_modules')), { code: 'ENOENT' });

async function until(check, label, timeout = 120000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const actual = await check();
    if (actual) return actual;
    await delay(350);
  }
  throw new Error(label);
}

const origin = await until(async () => {
  try {
    const { url } = JSON.parse(await readFile(join(archive, '.stackforge', 'launcher.json'), 'utf8'));
    const log = await readFile(join(testRoot, 'launcher.log'), 'utf8');
    if (log.includes(`${url}/dashboard`)) return url;
  } catch { /* The launcher is still starting. */ }
}, 'Windows launcher did not report its dashboard.', 45000);
assert.equal(origin, 'http://127.0.0.1:4310');
const identity = await (await fetch(origin + '/api/identity')).json();
assert.equal(identity.version, packageFile.version);
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
page.setDefaultTimeout(90000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const text = (selector, value) => page.waitForFunction(({ selector, value }) =>
  document.querySelector(selector)?.textContent.includes(value), { selector, value });

async function openProjects() {
  await page.locator('.sidebar a[href="/projects"]').click();
  await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor();
}

async function stopProject() {
  const button = page.locator('#runtime-action');
  await page.waitForFunction(() => document.querySelector('#runtime-action')?.dataset.action === 'stop');
  await button.click();
  await text('#selected-project-state', 'Stopped');
}

try {
  await page.goto(origin + '/dashboard');
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  await text('#dashboard-projects-message', 'Create or import a project');
  await page.locator('.sidebar a[href="/#project-form"]').click();
  const name = 'release-windows-app';
  await page.locator('#project-name').fill(name);
  for (const [stack, choice] of [['frontend', 'vue'], ['backend', 'express'], ['database', 'none']]) {
    await page.locator(`label.choice:has(input[name="${stack}"][value="${choice}"])`).click();
  }
  assert.ok(await page.locator('#install').isChecked());
  const [creation] = await Promise.all([
    page.waitForResponse(response => response.url() === origin + '/api/projects' && response.request().method() === 'POST'),
    page.locator('#create').click()
  ]);
  assert.equal(creation.status(), 202, await creation.text());
  const { id } = await creation.json();
  const created = await until(async () => {
    const result = await (await fetch(`${origin}/api/jobs/${id}`)).json();
    if (result.status === 'failed' || result.status === 'cancelled') {
      throw new Error(`Creation failed: ${result.error ?? result.message}\n${JSON.stringify(result.logs ?? []).slice(-2400)}`);
    }
    return result.status === 'complete' && result.result;
  }, 'Generated project did not finish installing dependencies.', 240000);
  assert.ok(created.path.endsWith('\\' + name));
  await openProjects();
  await text('#selected-project-name', name);
  await page.locator('#runtime-action').click();
  const frontend = page.locator('#runtime-frontend');
  const backend = page.locator('#runtime-backend');
  await frontend.waitFor({ timeout: 120000 });
  await backend.waitFor({ timeout: 120000 });
  const front = await page.request.get(await frontend.getAttribute('href'));
  const api = await page.request.get(await backend.getAttribute('href'));
  assert.ok(front.ok());
  assert.ok(api.ok());
  await stopProject();
  console.log(`Created and launched Vue and Express from the Windows release archive on Node ${process.versions.node}.`);

  const url = 'https://github.com/render-examples/express-hello-world';
  await page.locator('#project-import-toggle').click();
  await page.locator('#project-clone-url').fill(url);
  await page.locator('#project-clone-parent').fill(join(testRoot, 'clones'));
  const [cloned] = await Promise.all([
    page.waitForResponse(response => response.url() === origin + '/api/projects/clone' && response.request().method() === 'POST'),
    page.locator('#project-clone-submit').click()
  ]);
  assert.equal(cloned.status(), 201, await cloned.text());
  const project = await cloned.json();
  const commit = execFileSync('git', ['-C', project.path, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(commit, '039c34770852fb07cef7f9f0f8534c5de408b207');
  await text('#selected-project-name', 'express-hello-world');
  await page.locator('#preflight-check').click();
  await text('#preflight-results', 'Save a startup command for at least one service.');
  await page.getByRole('button', { name: 'Review startup configuration' }).click();
  await page.locator('#detect-startup').click();
  const suggestion = page.locator('#startup-suggestions li').filter({ hasText: /(?:npm|yarn)(?: run)? start/ });
  await suggestion.getByRole('button', { name: 'Add to draft' }).click();
  const service = page.locator('#project-startup-services .startup-service').first();
  assert.match(await service.locator('[name="command"]').inputValue(), /^(?:npm|yarn)(?: run)? start$/);
  const port = service.locator('[name="port"]');
  const path = service.locator('[name="openPath"]');
  if (!await port.inputValue()) await port.fill('3001');
  if (!await path.inputValue()) await path.fill('/');
  await page.locator('#project-startup-save').click();
  await text('#project-startup-message', 'Startup configuration saved.');
  await page.locator('#install-dependencies').click();
  await text('#dependency-status', 'Dependencies installed.');
  await page.locator('#preflight-check').click();
  await page.locator('#preflight-start').click();
  const link = page.locator('#runtime-custom-links a').first();
  await link.waitFor({ timeout: 120000 });
  const response = await page.request.get(await link.getAttribute('href'));
  assert.ok(response.ok());
  assert.match(await response.text(), /Hello from Render!/);
  await stopProject();
  assert.deepEqual(errors, []);
  await assert.rejects(access(join(archive, 'node_modules')), { code: 'ENOENT' });
  console.log(`Cloned ${url} (${commit}), installed detected dependencies, passed preflight and opened the ready link.`);
} catch (error) {
  console.error(await page.locator('body').innerText().then(value => value.slice(-3500)).catch(() => ''));
  throw error;
} finally { await browser.close(); }
