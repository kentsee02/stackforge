import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { access, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { npm } from '../../src/platform/process.mjs';
import { resolveWindowsNpmBinary } from '../../src/platform/windows-npm.mjs';

const windowsOnly = { skip: process.platform !== 'win32', timeout: 45000 };

test(
  'Windows npm preserves normal output, arguments and exit status, and can cancel at spawn',
  windowsOnly,
  async t => {
    const cwd = await realpath(await mkdtemp(join(tmpdir(), 'stackforge npm 准备-')));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await writeFile(
      join(cwd, 'package.json'),
      JSON.stringify({ scripts: { echo: 'node fixture.mjs', fail: 'node fixture.mjs fail' } })
    );
    await writeFile(
      join(cwd, 'fixture.mjs'),
      `
    const args = process.argv.slice(2);
    console.log(JSON.stringify(args));
    if (args[0] === 'fail') process.exitCode = 7;
  `
    );
    const args = ['run', 'echo', '--', 'two words', '华文', 'final\\'];
    const standard = await npm(args, { cwd, stdoutOnly: true });
    const signal = new AbortController().signal;
    assert.equal(await npm(args, { cwd, signal, stdoutOnly: true }), standard);
    await assert.rejects(npm(['run', 'fail'], { cwd, signal }), { exitCode: 7 });
    const pending = new AbortController();
    await assert.rejects(npm(['run', 'echo'], { cwd, signal: pending.signal, onSpawn: () => pending.abort() }), {
      name: 'AbortError'
    });
  }
);

test('Windows npm cancels a growing process tree without stopping another active job', windowsOnly, async t => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-npm-tree-')));
  const first = new AbortController(),
    second = new AbortController();
  const running = [];
  t.after(async () => {
    first.abort();
    second.abort();
    await Promise.allSettled(running);
    await rm(cwd, { recursive: true, force: true });
  });
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts: { tree: 'node tree.mjs launch' } }));
  await writeFile(
    join(cwd, 'tree.mjs'),
    `
    import { spawn } from 'node:child_process';
    import { appendFileSync, writeFileSync } from 'node:fs';
    const [mode, tag] = process.argv.slice(2);
    if (mode === 'launch') {
      writeFileSync(tag + '.launch', String(process.pid));
      const child = spawn(process.execPath, [import.meta.filename, 'middle', tag], { stdio: 'inherit', windowsHide: true });
      child.unref();
      setTimeout(() => {}, 12000);
    } else if (mode === 'middle') {
      writeFileSync(tag + '.middle', String(process.pid));
      const child = spawn(process.execPath, [import.meta.filename, 'leaf', tag], { stdio: 'inherit', windowsHide: true });
      child.unref();
      if (tag === 'first') {
        let remaining = 10;
        const launching = setInterval(() => {
          const extra = spawn(process.execPath, [import.meta.filename, 'extra', tag], { stdio: 'ignore', windowsHide: true });
          appendFileSync(tag + '.children', String(extra.pid) + '\\n');
          extra.unref();
          if (--remaining === 0) clearInterval(launching);
        }, 35);
      }
      setTimeout(() => {}, 12000);
    } else if (mode === 'leaf') {
      writeFileSync(tag + '.leaf', String(process.pid));
      const timer = setInterval(() => appendFileSync(tag + '.heartbeat', '.'), 25);
      setTimeout(() => clearInterval(timer), 12000);
    } else {
      setTimeout(() => {}, 12000);
    }
  `
  );
  const result = (tag, controller) => {
    const promise = npm(['run', 'tree', '--', tag], { cwd, signal: controller.signal, timeout: 22000 });
    running.push(promise);
    promise.catch(() => {});
    return promise;
  };
  const firstRun = result('first', first),
    secondRun = result('second', second);
  const healthy = async tag => {
    for (let i = 0; i < 100; i++) {
      const heartbeat = await readFile(join(cwd, tag + '.heartbeat'), 'utf8').catch(() => '');
      if (heartbeat.length >= 3) return heartbeat.length;
      await delay(50);
    }
    assert.fail(tag + ' descendant did not start');
  };
  const alive = pid => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      throw error;
    }
  };
  const pids = tag =>
    Promise.all(
      ['.launch', '.middle', '.leaf'].map(async suffix => Number(await readFile(join(cwd, tag + suffix), 'utf8')))
    );
  await Promise.all([healthy('first'), healthy('second')]);
  const firstPids = await pids('first');
  const secondPids = await pids('second');
  first.abort();
  await assert.rejects(firstRun, { name: 'AbortError' });
  const extra = (await readFile(join(cwd, 'first.children'), 'utf8')).trim().split('\n').map(Number);
  assert.ok(extra.length > 0 && [...firstPids, ...extra].every(pid => !alive(pid)));
  assert.ok(secondPids.every(alive));
  const before = await healthy('second');
  await delay(150);
  assert.ok((await healthy('second')) > before);
  second.abort();
  await assert.rejects(secondRun, { name: 'AbortError' });
  assert.ok(secondPids.every(pid => !alive(pid)));
});

test('resolveWindowsNpmBinary caches compiled binaries by source hash, prunes stale helpers, and falls back when cache is unwritable', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-win-cache-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceFile = join(root, 'helper.cs');
  await writeFile(sourceFile, 'class Helper { static void Main() {} }\n');
  const cacheDir = join(root, 'cache');
  const stale = join(cacheDir, 'windows-npm-0000000000000000.exe');
  await rm(cacheDir, { recursive: true, force: true });
  await import('node:fs/promises').then(fs => fs.mkdir(cacheDir, { recursive: true }));
  await writeFile(stale, 'stale-binary');

  let compiles = 0;
  const executeCommand = async (_compiler, args) => {
    compiles++;
    const outArg = args.find(arg => arg.startsWith('/out:'));
    await writeFile(outArg.slice(5), 'compiled-binary-' + compiles);
  };

  const first = await resolveWindowsNpmBinary({ cacheDir, sourceFile, compilerPath: 'mock-csc', executeCommand });
  assert.equal(compiles, 1);
  assert.match(first, /windows-npm-[a-f0-9]{16}\.exe$/);
  assert.deepEqual(await readdir(cacheDir), [first.split(/[/\\]/).pop()]);

  const second = await resolveWindowsNpmBinary({ cacheDir, sourceFile, compilerPath: 'mock-csc', executeCommand });
  assert.equal(second, first);
  assert.equal(compiles, 1);

  const competingCommand = async (_compiler, args) => {
    compiles++;
    const outArg = args.find(arg => arg.startsWith('/out:'));
    await writeFile(outArg.slice(5), 'tmp-binary');
    // Simulate a concurrent worker winning the rename before our atomic rename runs.
    await writeFile(first, 'winning-binary');
  };
  await rm(first);
  const contended = await resolveWindowsNpmBinary({
    cacheDir,
    sourceFile,
    compilerPath: 'mock-csc',
    executeCommand: competingCommand,
    renameFile: async () => {
      throw Object.assign(new Error('in use'), { code: 'EPERM' });
    }
  });
  assert.equal(contended, first);
  assert.equal(await readFile(first, 'utf8'), 'winning-binary');
  assert.deepEqual(await readdir(cacheDir), [first.split(/[/\\]/).pop()]);

  const blockedCacheDir = join(root, 'blocked');
  await writeFile(blockedCacheDir, 'not-a-directory');
  const fallback = await resolveWindowsNpmBinary({
    cacheDir: blockedCacheDir,
    sourceFile,
    compilerPath: 'mock-csc',
    executeCommand
  });
  t.after(() => rm(dirname(fallback), { recursive: true, force: true }));
  assert.ok(fallback.startsWith(join(tmpdir(), 'stackforge-windows-npm-')));
  await access(fallback);
});
