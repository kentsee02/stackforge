import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { translate, normalizeLocale } from '../../public/shared/i18n.js';
import { messageCodes } from '../../public/shared/message-codes.js';
import { messages } from '../../public/shared/messages.js';
import { API_ERRORS, apiError } from '../../src/contracts/api-errors.mjs';
import { catalog } from '../../src/generation/catalog.mjs';
import {
  generatedReadme,
  frontendFiles,
  expressFiles,
  nestFiles,
  devScript
} from '../../src/generation/templates.mjs';
import { createApp, identity } from '../../src/http/server.mjs';
import { renderWorkspace } from '../../src/http/workspace-layout.mjs';

test('English is the default; unsupported or missing language preferences fall back to English', () => {
  for (const value of [undefined, null, '', 'en', 'fr', 'zh-TW', '<script>'])
    assert.equal(normalizeLocale(value), 'en');
  assert.equal(normalizeLocale('zh-CN'), 'zh-CN');
  assert.equal(translate('检查并创建项目'), 'Check and create project');
  assert.equal(translate('检查并创建项目', 'zh-CN'), '检查并创建项目');
});

test('workspace entry points show the server version and load their allowlisted assets', async t => {
  const server = createApp({ stateDir: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const route of ['/', '/dashboard', '/environment', '/integrations', '/projects', '/settings', '/tasks']) {
    const response = await fetch(base + route);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes(`<span>v${identity.version}</span>`));
    const sidebar = /<aside class="sidebar">[\s\S]+?<\/aside>/.exec(html)?.[0];
    assert.ok(sidebar, route);
    assert.equal([...sidebar.matchAll(/class="side-(?:active|link)[^"]*"/g)].length, 7, route);
    assert.deepEqual(
      [...sidebar.matchAll(/href="([^"]+)" aria-current="page"/g)].map(match => match[1]),
      [route === '/' ? '#project-form' : route]
    );
    assert.equal(sidebar.includes('id="requirements"'), route === '/');
    assert.match(sidebar, /class="side-footer"/);
    assert.equal([...html.matchAll(/id="language"/g)].length, 1, route);
    for (const [, asset] of html.matchAll(/(?:src|href)="(\/[^"#]+\.(?:css|js))"/g)) {
      const result = await fetch(base + asset);
      assert.equal(result.status, 200, asset);
      assert.match(result.headers.get('content-type'), /text\/(?:javascript|css)/);
      await result.arrayBuffer();
    }
  }
  for (const route of [
    '/projects/database.js',
    '/projects/dialogs.js',
    '/projects/startup.js',
    '/projects/dependencies.js',
    '/projects/tools.js',
    '/projects/preflight.js',
    '/projects/development-postgres.js',
    '/projects/cloud-database.js',
    '/projects/drizzle-preview.js',
    '/api.js',
    '/projects/database/archives.js',
    '/projects/database/compose.js',
    '/projects/database/connections.js',
    '/projects/database/discovery.js',
    '/projects/database/resources.js',
    '/i18n.js',
    '/message-codes.js',
    '/messages.js',
    '/task-notices.js',
    '/template-store.js',
    '/preview.js',
    '/templates.js',
    '/task-runner.js',
    '/plex-regular.ttf'
  ]) {
    const asset = await fetch(base + route);
    assert.equal(asset.status, 200, route);
    await asset.arrayBuffer();
  }
  const privateFile = await fetch(base + '/.stackforge/projects.json');
  assert.equal(privateFile.status, 404);
  await privateFile.arrayBuffer();
});

test('message catalog covers static copy and stack choices with matching runtime slots', async () => {
  const known = new Map(messages);
  assert.equal(known.size, messages.length, 'Chinese source keys must be unique');
  for (const [zh, en] of messages) {
    assert.equal(/\p{Script=Han}/u.test(en), false, en);
    assert.deepEqual(
      [...zh.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort(),
      [...en.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
    );
    if (!zh.includes('{')) assert.equal(translate(zh), en);
  }
  const translations = new Set(messages.flat());
  for (const page of ['create', 'dashboard', 'environment', 'integrations', 'projects', 'settings', 'tasks']) {
    const source = await readFile(new URL(`../../public/${page}/index.html`, import.meta.url), 'utf8');
    const html = await renderWorkspace(source, page === 'create' ? '/' : '/' + page, identity.version);
    assert.match(html, /<html lang="en">/);
    assert.match(html, /id="language"/);
    for (const match of html.matchAll(/data-i18n(?:-placeholder|-aria-label|-content)?="([^"]+)"/g)) {
      const key = match[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&');
      assert.ok(translations.has(key), key);
    }
  }
  const dialogsSource = await readFile(new URL('../../public/projects/dialogs.js', import.meta.url), 'utf8');
  for (const match of dialogsSource.matchAll(/data-i18n(?:-placeholder|-aria-label|-content)?="([^"]+)"/g)) {
    const key = match[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&');
    assert.ok(translations.has(key), `dialogs.js: ${key}`);
  }
  for (const [code, template] of Object.entries(API_ERRORS)) {
    const entry = messageCodes[code];
    assert.ok(entry, `Missing messageCodes entry for ${code}`);
    assert.equal(entry.en, template, code);
    assert.equal(/\p{Script=Han}/u.test(entry.en), false, code);
    assert.ok(entry['zh-CN'] && /\p{Script=Han}/u.test(entry['zh-CN']), `Missing zh-CN for ${code}`);
    assert.deepEqual(
      [...entry.en.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort(),
      [...entry['zh-CN'].matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort(),
      code
    );
  }
  assert.equal(translate(apiError('PROJECT_NOT_FOUND'), 'en'), 'This project was not found in StackForge.');
  assert.equal(translate(apiError('PROJECT_NOT_FOUND'), 'zh-CN'), 'StackForge 的记录中找不到这个项目。');
  assert.equal(
    translate({ code: 'LOCATION_SAVE_FAILED', params: { error: apiError('INVALID_ORIGIN') } }, 'en'),
    'Unable to save this location: Invalid request origin. Refresh the local page and retry.'
  );
  assert.equal(
    translate({ code: 'LOCATION_SAVE_FAILED', params: { error: apiError('INVALID_ORIGIN') } }, 'zh-CN'),
    '无法保存此位置：请求来源无效，请刷新本机页面后重试。'
  );
  assert.equal(
    translate({ code: 'LOCATION_SAVE_FAILED', params: { error: 'Page not found.' } }, 'zh-CN'),
    '无法保存此位置：页面不存在。'
  );
  assert.equal(translate({ code: 'UNKNOWN_CODE', fallback: 'Page not found.' }, 'zh-CN'), '页面不存在。');
  for (const items of Object.values(catalog))
    for (const item of items)
      for (const field of ['name', 'detail']) assert.equal(/\p{Script=Han}/u.test(translate(item[field])), false);
});

test('runtime diagnostics and legacy task logs translate while retaining names, paths, and CLI output', () => {
  assert.equal(
    translate('已完成，跳过：安装 npm 依赖（可取消，失败后可继续）'),
    'Already completed, skipping: Installing npm dependencies (cancellable and resumable)'
  );
  assert.equal(
    translate('Completed steps retained: 4. Project files are preserved.', 'zh-CN'),
    '已保留 4 个完成步骤与项目文件。'
  );
  assert.equal(translate('当前账号：octocat'), 'Current account: octocat');
  assert.equal(
    translate('已应用「创建项目」，GitHub 发布保持关闭。'),
    'Applied “创建项目”. GitHub publishing is off.'
  );
  assert.equal(
    translate('本地项目已保留。GitHub 发布未完成：找不到这个创建任务。'),
    'Local project preserved. GitHub publishing failed: Cannot find this creation task.'
  );
  assert.equal(
    translate('解析技术栈与依赖版本\nadded 42 packages\nC:\\开发\\my-app'),
    'Resolving stack and dependency versions\nadded 42 packages\nC:\\开发\\my-app'
  );
  assert.equal(
    translate('下载失败（HTTP 503）：registry.npmjs.org'),
    'Download failed (HTTP 503): registry.npmjs.org'
  );
  assert.equal(translate('octocat/demo 已存在'), 'octocat/demo already exists');
  assert.equal(translate('Declared dependency', 'zh-CN'), '声明的依赖');
  assert.equal(translate('Environment variable DATABASE_URL is missing', 'zh-CN'), '缺少环境变量 DATABASE_URL');
  assert.equal(
    translate('PostgreSQL · localhost:5432/portal · 共享数据库'),
    'PostgreSQL · localhost:5432/portal · Shared database'
  );
});

test('generated documentation, starter code and development messages are English', () => {
  for (const frontend of ['vue', 'react', 'none'])
    for (const backend of ['spring', 'express', 'nestjs', 'none'])
      for (const database of ['mysql', 'postgres', 'none']) {
        if ((frontend === 'none' && backend === 'none') || (backend === 'none' && database !== 'none')) continue;
        const options = { name: 'english-starter', frontend, backend, database };
        const readme = generatedReadme(options);
        assert.match(readme, /## Start developing/);
        const starter = backend === 'nestjs' ? nestFiles(options, {}) : expressFiles(options, {});
        assert.equal(
          /\p{Script=Han}/u.test(
            readme + JSON.stringify(frontendFiles(options, {})) + JSON.stringify(starter) + devScript(options)
          ),
          false
        );
        if (database !== 'none') assert.match(readme, /retaining the data volume/);
      }
});
