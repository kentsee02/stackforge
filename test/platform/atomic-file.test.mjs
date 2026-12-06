import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeAtomicFile, writeAtomicJson } from '../../src/platform/atomic-file.mjs';
import { samePath } from '../../src/platform/paths.mjs';
import { Settings } from '../../src/platform/settings.mjs';

test('writeAtomicJson writes files and cleans up temporary files when rename fails', async t => {
  const root = await mkdtemp(join(tmpdir(), 'stackforge-atomic-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));

  const target = join(root, 'nested', 'state.json');
  await writeAtomicJson(target, { version: 1, ok: true });
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), { version: 1, ok: true });
  assert.deepEqual(await readdir(join(root, 'nested')), ['state.json']);

  const directoryTarget = join(root, 'occupied');
  await mkdir(directoryTarget);
  await assert.rejects(writeAtomicFile(directoryTarget, 'blocked', { retries: 1 }));
  assert.deepEqual((await readdir(root)).sort(), ['nested', 'occupied']);
});

test('samePath follows platform case rules and Settings preserves valid entries across partial corruption', async t => {
  assert.equal(samePath('', '/tmp/a'), false);
  assert.equal(samePath('/tmp/a', '/tmp/a'), true);
  if (process.platform === 'win32') {
    assert.equal(samePath('C:\\Projects\\Demo', 'c:\\projects\\demo'), true);
  }

  const root = await mkdtemp(join(tmpdir(), 'stackforge-settings-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));
  const file = join(root, 'settings.json');
  const firstValid = process.platform === 'win32' ? 'C:\\Projects\\One' : '/tmp/projects-one';
  const secondValid = process.platform === 'win32' ? 'C:\\Projects\\Two' : '/tmp/projects-two';
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      aiModel: 'llama3:local',
      rememberDirectory: true,
      directory: 'not-absolute',
      recentDirectories: ['relative/bad', firstValid, secondValid]
    })
  );

  const settings = new Settings(file);
  await settings.ready;
  assert.equal(settings.value.aiModel, 'llama3:local');
  assert.equal(settings.value.rememberDirectory, true);
  assert.equal(settings.value.directory, firstValid);
  assert.deepEqual(settings.value.recentDirectories, [firstValid, secondValid]);
});
