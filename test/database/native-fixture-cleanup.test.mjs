import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  renameNativeTestDirectory,
  withNativeTestCleanup
} from '../../scripts/integration/native-test-cleanup.mjs';

test(
  'native fixture cleanup retries while Windows still holds a directory handle',
  {
    skip: process.platform !== 'win32',
    timeout: 15000
  },
  async t => {
    const root = await mkdtemp(join(tmpdir(), 'stackforge-cleanup-test-'));
    const data = join(root, 'data');
    await mkdir(data);
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));
    const lock = spawn(process.execPath, ['-e', 'process.stdin.resume(); process.stdout.write("ready");'], {
      cwd: data,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore']
    });
    const closed = once(lock, 'close');
    let release;
    try {
      await once(lock.stdout, 'data', { signal: AbortSignal.timeout(5000) });
      await withNativeTestCleanup(root, async () => {
        await assert.rejects(rm(data, { recursive: true }), { code: /^(EBUSY|EPERM)$/ });
        release = setTimeout(() => lock.stdin.end(), 450);
      });
      await assert.rejects(stat(root), { code: 'ENOENT' });
    } finally {
      clearTimeout(release);
      lock.stdin.end();
      await closed;
    }
  }
);

test(
  'native replacement check waits for Windows to release the verified directory',
  {
    skip: process.platform !== 'win32',
    timeout: 15000
  },
  async t => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-rename-test-')));
    const data = join(root, 'data');
    const original = join(root, 'data-original');
    await mkdir(data);
    await writeFile(join(data, 'fixture.txt'), 'original');
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));
    const lock = spawn(process.execPath, ['-e', 'process.stdin.resume(); process.stdout.write("ready");'], {
      cwd: data,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore']
    });
    const closed = once(lock, 'close');
    let release;
    try {
      await once(lock.stdout, 'data', { signal: AbortSignal.timeout(5000) });
      assert.equal(dirname(await realpath(data)), root);
      assert.equal(dirname(original), root);
      await assert.rejects(rename(data, original), { code: /^(EBUSY|EPERM)$/ });
      release = setTimeout(() => lock.stdin.end(), 450);
      await renameNativeTestDirectory(root, 'data', 'data-original');
      assert.equal(await readFile(join(original, 'fixture.txt'), 'utf8'), 'original');
      await assert.rejects(stat(data), { code: 'ENOENT' });
    } finally {
      clearTimeout(release);
      lock.stdin.end();
      await closed;
    }
  }
);
