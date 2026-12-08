import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkArchitecture } from '../../scripts/check-architecture.mjs';
import { checkLocalization } from '../../scripts/check-localization.mjs';
import { checkSyntax } from '../../scripts/check-syntax.mjs';

async function writeTree(root, entries) {
  const files = [];
  for (const [relativePath, content] of Object.entries(entries)) {
    const file = join(root, relativePath);
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, content, 'utf8');
    files.push(file);
  }
  return files;
}

test('checkArchitecture enforces module boundaries and cycle rules while allowing valid shared layers', async t => {
  const root = await mkdtemp(join(tmpdir(), 'stackforge-arch-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));

  const validRoot = join(root, 'valid');
  const validFiles = await writeTree(validRoot, {
    'contracts/types.mjs': 'export {};\n',
    'platform/io.mjs': "import '../contracts/types.mjs';\nexport const read = () => {};\n",
    'workspace/scan.mjs':
      "import '../platform/io.mjs';\nimport '../contracts/types.mjs';\nexport const scan = () => {};\n",
    'database/helper.mjs':
      "/** @typedef {import('./service.mjs').DbState} DbState */\nexport const help = () => {};\n",
    'database/service.mjs':
      "import '../workspace/scan.mjs';\nimport '../contracts/types.mjs';\nimport '../platform/io.mjs';\nimport './helper.mjs';\n/** @typedef {{ ok: boolean }} DbState */\nexport const run = () => {};\n",
    'projects/manager.mjs':
      "import '../workspace/scan.mjs';\nimport '../contracts/types.mjs';\nexport const manage = () => {};\n"
  });
  await checkArchitecture(validRoot, validFiles);

  const dbToProjects = join(root, 'db-to-projects');
  await assert.rejects(
    checkArchitecture(
      dbToProjects,
      await writeTree(dbToProjects, {
        'projects/config.mjs': 'export const key = 1;\n',
        'database/repo.mjs': "import { key } from '../projects/config.mjs';\nexport { key };\n"
      })
    ),
    /Database modules must use shared workspace contracts/
  );

  const workspaceToProjects = join(root, 'workspace-to-projects');
  await assert.rejects(
    checkArchitecture(
      workspaceToProjects,
      await writeTree(workspaceToProjects, {
        'projects/runtime.mjs': 'export const run = () => {};\n',
        'workspace/scan.mjs': "import { run } from '../projects/runtime.mjs';\nexport { run };\n"
      })
    ),
    /Workspace scanning must be independent of application modules/
  );

  const workspaceToDatabase = join(root, 'workspace-to-database');
  await assert.rejects(
    checkArchitecture(
      workspaceToDatabase,
      await writeTree(workspaceToDatabase, {
        'database/store.mjs': 'export const store = {};\n',
        'workspace/scan.mjs': "import { store } from '../database/store.mjs';\nexport { store };\n"
      })
    ),
    /Workspace scanning must be independent of application modules/
  );

  const projectsToDatabase = join(root, 'projects-to-database');
  await assert.rejects(
    checkArchitecture(
      projectsToDatabase,
      await writeTree(projectsToDatabase, {
        'database/store.mjs': 'export const store = {};\n',
        'projects/workflow.mjs': "import { store } from '../database/store.mjs';\nexport { store };\n"
      })
    ),
    /Project and generation modules must receive database capabilities through the composition root/
  );

  const cycle = join(root, 'cycle');
  await assert.rejects(
    checkArchitecture(
      cycle,
      await writeTree(cycle, {
        'projects/a.mjs': "import './b.mjs';\nexport const a = 1;\n",
        'projects/b.mjs': "import './a.mjs';\nexport const b = 2;\n"
      })
    ),
    /Circular source dependency/
  );

  const platformToPublic = join(root, 'platform-to-public');
  const platformFiles = await writeTree(join(platformToPublic, 'src'), {
    'platform/desktop.mjs': "import '../../public/shared/messages.js';\nexport const open = () => {};\n"
  });
  await assert.rejects(
    checkArchitecture(join(platformToPublic, 'src'), platformFiles),
    /Server modules must not import frontend assets/
  );

  const httpToPublic = join(root, 'http-to-public');
  const httpFiles = await writeTree(join(httpToPublic, 'src'), {
    'http/layout.mjs': "import '../../public/shared/messages.js';\nexport const render = () => '';\n"
  });
  await assert.rejects(
    checkArchitecture(join(httpToPublic, 'src'), httpFiles),
    /Server modules must not import frontend assets/
  );

  const platformOutside = join(root, 'platform-outside');
  const outsideFiles = await writeTree(join(platformOutside, 'src'), {
    'platform/tool.mjs': "import '../../scripts/helper.mjs';\nexport const run = () => {};\n"
  });
  await assert.rejects(
    checkArchitecture(join(platformOutside, 'src'), outsideFiles),
    /Platform helpers must be independent of application modules/
  );
});

test('checkLocalization enforces English keys in code and HTML while permitting regexes and the catalog', async t => {
  const root = await mkdtemp(join(tmpdir(), 'stackforge-i18n-check-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));

  const catalog = join(root, 'messages.js');
  const contractsCatalog = join(root, 'workspace-labels.mjs');
  const validFiles = await writeTree(root, {
    'messages.js': "export const messages = [['中文词条', 'English entry']];\n",
    'workspace-labels.mjs': "export const workspaceLabels = { chinese: '华文' };\n",
    'legacy.mjs': "export const legacyPattern = /已完成|已停止/;\nexport const message = 'Project stopped.';\n",
    'view.html': '<p data-i18n="Project stopped.">Project stopped.</p>\n'
  });
  await checkLocalization(validFiles, [catalog, contractsCatalog]);

  const stringLiteral = join(root, 'bad-string.mjs');
  await writeFile(stringLiteral, "export const error = '项目不存在';\n", 'utf8');
  await assert.rejects(checkLocalization([stringLiteral], catalog), /Use an English source key/);

  const templateLiteral = join(root, 'bad-template.js');
  await writeFile(templateLiteral, 'export const label = value => `状态：${value}`;\n', 'utf8');
  await assert.rejects(checkLocalization([templateLiteral], catalog), /Use an English source key/);

  const htmlFile = join(root, 'bad-view.html');
  await writeFile(htmlFile, '<p>中文界面</p>\n', 'utf8');
  await assert.rejects(checkLocalization([htmlFile], catalog), /Use English source text and catalog translations/);
});

test('checkSyntax accepts valid modern ESM and rejects invalid JavaScript syntax', async t => {
  const root = await mkdtemp(join(tmpdir(), 'stackforge-syntax-check-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));

  const files = await writeTree(root, {
    'valid.mjs':
      "import meta from './pkg.json' with { type: 'json' };\nawait Promise.resolve(meta);\nexport const ok = true;\n"
  });
  await checkSyntax(files);

  const invalid = join(root, 'broken.mjs');
  await writeFile(invalid, 'export function broken( {\n  return 1;\n}\n', 'utf8');
  await assert.rejects(
    checkSyntax([invalid]),
    err => err instanceof SyntaxError && err.message.includes('broken.mjs:2:')
  );
});
