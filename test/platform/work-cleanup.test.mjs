import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cleanWorkRun, findWorkArtifacts } from '../../scripts/clean-work.mjs';

test('work cleanup previews generated build artifacts and only removes an explicitly selected run', async t => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-clean-work-')));
  t.after(() => rm(workspace, { recursive: true, force: true, maxRetries: 4 }));
  const run = 'create-stacks/Run with spaces Ab123c';
  const runRoot = join(workspace, 'work', run);
  const project = join(runRoot, 'fixture');
  const outside = join(workspace, 'other');
  const moduleFile = join(project, 'node_modules', 'built.js');
  const database = join(project, 'backend', 'data', 'app.sqlite');
  await mkdir(join(runRoot, 'workspace', 'jobs'), { recursive: true });
  await mkdir(join(project, 'node_modules'), { recursive: true });
  await mkdir(join(project, 'backend', 'data'), { recursive: true });
  await mkdir(outside);
  await writeFile(
    join(project, 'stackforge.json'),
    JSON.stringify({ generator: 'StackForge', options: { name: 'fixture' } })
  );
  await writeFile(moduleFile, 'cached');
  await writeFile(database, 'data');
  await writeFile(join(outside, 'keep'), 'outside');
  await symlink(outside, join(project, 'backend', '.venv'), process.platform === 'win32' ? 'junction' : 'dir');
  await symlink(
    outside,
    join(project, 'node_modules', 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );

  const preview = await findWorkArtifacts(workspace);
  assert.deepEqual(
    preview.map(({ run, files, bytes }) => ({ run, files, bytes })),
    [{ run, files: 1, bytes: 6 }]
  );
  assert.equal(await readFile(moduleFile, 'utf8'), 'cached');
  await assert.rejects(cleanWorkRun(workspace, '../other'), /No removable build artifacts/);
  assert.equal((await cleanWorkRun(workspace, run)).length, 1);
  await assert.rejects(stat(moduleFile), { code: 'ENOENT' });
  assert.equal(await readFile(database, 'utf8'), 'data');
  assert.equal(await readFile(join(outside, 'keep'), 'utf8'), 'outside');
});

test('historical fixture cleanup requires build metadata and skips project data', async t => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-history-clean-')));
  t.after(() => rm(workspace, { recursive: true, force: true, maxRetries: 4 }));
  const run = join(workspace, 'work', 'historical-fixture');
  await mkdir(join(run, 'server', 'obj'), { recursive: true });
  await mkdir(join(run, 'unknown', 'bin'), { recursive: true });
  await mkdir(join(run, 'server', 'data', 'node_modules'), { recursive: true });
  await writeFile(join(run, 'server', 'Demo.csproj'), '<Project />');
  await writeFile(join(run, 'server', 'data', 'package.json'), '{}');
  const preview = await findWorkArtifacts(workspace, undefined, { measureSizes: false });
  assert.deepEqual(
    preview.map(({ run, path }) => [run, path]),
    [['historical-fixture', join(run, 'server', 'obj')]]
  );
  await cleanWorkRun(workspace);
  await assert.rejects(stat(join(run, 'server', 'obj')), { code: 'ENOENT' });
  assert.ok((await stat(join(run, 'unknown', 'bin'))).isDirectory());
  assert.ok((await stat(join(run, 'server', 'data', 'node_modules'))).isDirectory());
});
