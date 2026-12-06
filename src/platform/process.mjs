import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { windowsNpmSupervisor } from './windows-npm.mjs';
import { assertDirectoryIdentity, directoryIdentity } from './project-identity.mjs';

export function cancelled() {
  const error = new Error('Task cancelled. Completed files and steps are preserved.');
  error.name = 'AbortError';
  return error;
}

export function throwIfCancelled(signal) {
  if (signal?.aborted) throw cancelled();
}

export async function terminateTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    await new Promise(resolve => {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      });
      killer.once('error', () => {
        child.kill();
        resolve();
      });
      killer.once('close', resolve);
    });
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

export function stopProcessTree(child) {
  if (!child.pid) return Promise.resolve();
  if (process.platform === 'win32') return terminateTree(child);

  // Generated launchers handle SIGTERM and shut down their own child groups.
  // Signal the group too so a Compose startup command in progress is interrupted.
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    const closed = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(async () => {
      child.off('close', closed);
      await terminateTree(child);
      resolve();
    }, 3000);
    child.once('close', closed);
  });
}

/**
 * @typedef {{ path: string, offset: number, bytes: number }} CommandInputFile
 */
/**
 * @typedef {object} CommandOptions
 * @property {string} [cwd]
 * @property {NodeJS.ProcessEnv} [env]
 * @property {(output: string, stream: 'stdout' | 'stderr') => void} [log]
 * @property {number} [timeout]
 * @property {AbortSignal} [signal]
 * @property {boolean} [stdoutOnly]
 * @property {number} [stdoutLimit]
 * @property {string | Uint8Array} [input]
 * @property {CommandInputFile} [inputFile]
 * @property {boolean} [allowPartialInput]
 * @property {number} [binaryLimit]
 * @property {string} [binaryFile]
 * @property {boolean | string} [shell]
 * @property {boolean} [windowsVerbatimArguments]
 * @property {() => void} [onSpawn]
 */
/**
 * @param {string} command
 * @param {string[]} args
 * @param {CommandOptions} [options]
 * @param {{ spawn?: (program: string, args: string[], options: import('node:child_process').SpawnOptions) => import('node:child_process').ChildProcess, stop?: typeof terminateTree }} [supervisor]
 */
export function run(
  command,
  args,
  {
    cwd,
    env = process.env,
    log = () => {},
    timeout = 600_000,
    signal,
    stdoutOnly = false,
    stdoutLimit = 4000,
    input,
    inputFile,
    allowPartialInput = false,
    binaryLimit,
    binaryFile,
    shell = false,
    windowsVerbatimArguments = false,
    onSpawn
  } = {},
  supervisor
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelled());
      return;
    }
    const child = (supervisor?.spawn ?? spawn)(command, args, {
      cwd,
      env,
      shell,
      windowsVerbatimArguments,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: [input || inputFile ? 'pipe' : 'ignore', 'pipe', 'pipe']
    });
    if (onSpawn) child.once('spawn', onSpawn);
    let tail = '';
    let stdout = '';
    let stopped;
    let killing;
    let stopFailure;
    const collect = (chunk, stream) => {
      const value = chunk.replace(/\x1b\[[0-9;]*m/g, '');
      tail = (tail + value).slice(-4000);
      log(value, stream);
    };
    const stop = error => {
      if (stopped) return;
      stopped = error;
      killing = (supervisor?.stop ?? terminateTree)(child).catch(error => {
        stopFailure = error;
        child.stdin?.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
      });
    };
    const binary = [];
    let size = 0;
    const limitError = () =>
      Object.assign(new Error(`The database backup exceeds the ${binaryLimit / 1024 ** 2} MiB limit.`), {
        code: 'OUTPUT_LIMIT'
      });
    let outputTask;
    if (binaryFile) {
      const bounded = new Transform({
        transform(chunk, _, done) {
          size += chunk.length;
          if (size > binaryLimit) done(limitError());
          else done(null, chunk);
        }
      });
      outputTask = pipeline(
        child.stdout,
        bounded,
        createWriteStream(binaryFile, { flags: 'wx', mode: 0o600 })
      ).catch(stop);
    } else if (binaryLimit) {
      child.stdout.on('data', chunk => {
        if (stopped) return;
        size += chunk.length;
        if (size > binaryLimit) stop(limitError());
        else binary.push(chunk);
      });
    } else {
      child.stdout.setEncoding('utf8').on('data', chunk => {
        if (stdoutOnly) stdout = (stdout + chunk).slice(-stdoutLimit);
        collect(chunk, 'stdout');
      });
    }
    child.stderr.setEncoding('utf8').on('data', chunk => collect(chunk, 'stderr'));
    let inputError;
    let inputTask;
    if (inputFile) {
      const start = inputFile.offset;
      inputTask = pipeline(
        createReadStream(inputFile.path, { start, end: start + inputFile.bytes - 1 }),
        child.stdin
      ).catch(error => {
        inputError = error;
      });
    } else if (input) {
      child.stdin.once('error', error => {
        inputError = error;
      });
      child.stdin.end(input);
    }
    const abort = () => stop(cancelled());
    const timer =
      timeout > 0
        ? setTimeout(() => stop(new Error(`${command} timed out. Check your network and retry.`)), timeout)
        : undefined;
    signal?.addEventListener('abort', abort, { once: true });
    const clean = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    let spawnError;
    child.on('error', error => {
      spawnError = new Error(`Cannot run ${command}: ${error.message}`);
    });
    child.on('close', async code => {
      clean();
      await Promise.all([inputTask, outputTask]);
      if (killing) await killing;
      if (stopFailure) reject(stopFailure);
      else if (stopped) reject(stopped);
      else if (spawnError) reject(spawnError);
      else if (
        code === 0 &&
        inputError &&
        !(allowPartialInput && ['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(inputError.code))
      )
        reject(inputError);
      else if (code === 0)
        resolve(
          binaryFile
            ? { path: binaryFile, offset: 0, bytes: size }
            : binaryLimit
              ? Buffer.concat(binary, size)
              : stdoutOnly
                ? stdout
                : tail
        );
      else reject(Object.assign(new Error(`${command} exited with code ${code}\n${tail}`), { exitCode: code }));
    });
    if (signal?.aborted) abort();
  });
}

export function npmCommand() {
  const candidates = [
    process.env.npm_execpath,
    join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  ];
  const cli = candidates.find(p => p?.endsWith('npm-cli.js') && existsSync(p));
  if (cli) return { command: process.execPath, prefix: [cli] };
  if (process.platform !== 'win32') return { command: 'npm', prefix: [] };
  throw new Error('Cannot find npm-cli.js. Install the official Node.js LTS distribution, including npm.');
}

export async function npm(args, options) {
  const { command, prefix } = npmCommand();
  const signal = options?.signal;
  throwIfCancelled(signal);
  let supervisor;
  if (process.platform === 'win32' && signal && !options?.shell) {
    try {
      supervisor = await windowsNpmSupervisor();
    } catch (error) {
      throwIfCancelled(signal);
      throw error;
    }
  }
  return run(command, [...prefix, ...args], options, supervisor);
}

const installFlags = ['--include=dev', '--no-audit', '--no-fund'];
const dependencyPathChanged = 'A project dependency folder has moved or points outside the project.';

async function dependencyDirectory(path) {
  const info = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (info && (!info.isDirectory() || info.isSymbolicLink() || relative(path, await realpath(path))))
    throw new Error(dependencyPathChanged);
  return Boolean(info);
}

export async function installNodeDependencies(options, command = npm) {
  const cwd = await realpath(options.cwd);
  const config = { ...options, cwd };
  const manifestPath = join(cwd, 'package.json');
  const manifest = await readFile(manifestPath, 'utf8');
  const { workspaces = [] } = JSON.parse(manifest);
  // Clean installation is scoped to the root and the literal workspaces used by our generators.
  if (!Array.isArray(workspaces) || workspaces.some(folder => folder !== 'frontend' && folder !== 'backend')) {
    return command(['install', ...installFlags], config);
  }
  const rootIdentity = directoryIdentity(await lstat(cwd, { bigint: true }));
  const verifyFolders = async () => {
    await assertDirectoryIdentity(cwd, rootIdentity, dependencyPathChanged);
    const roots = [cwd, ...workspaces.map(folder => join(cwd, folder))];
    const installed = await Promise.all(
      roots.map(async root => {
        if (!(await dependencyDirectory(root))) throw new Error(dependencyPathChanged);
        return dependencyDirectory(join(root, 'node_modules'));
      })
    );
    return installed.some(Boolean);
  };
  if (!(await verifyFolders())) return command(['install', ...installFlags], config);
  // An interrupted npm install can leave a package manifest behind without its entry files.
  await command(['install', '--package-lock-only', '--ignore-scripts', ...installFlags], config);
  await verifyFolders();
  if ((await readFile(manifestPath, 'utf8')) !== manifest)
    throw new Error('The project dependency manifest changed during installation. Retry installation.');
  throwIfCancelled(options.signal);
  return command(['ci', ...installFlags], config);
}

export function maven(
  args,
  options,
  command = run,
  wrapper = process.platform === 'win32' ? 'mvnw.cmd' : './mvnw'
) {
  if (process.platform !== 'win32') return command(wrapper, args, options);
  if (typeof wrapper !== 'string' || !wrapper || /["\x00-\x1f]/.test(wrapper)) {
    throw new Error('Unsupported Windows Maven Wrapper path.');
  }
  // Windows Maven actions use fixed goals and switches. Keep paths out of cmd's command text.
  if (args.some(arg => typeof arg !== 'string' || !/^[a-z0-9_.:/=+-]+$/i.test(arg))) {
    throw new Error('Unsupported Windows Maven argument.');
  }
  const env = options?.env ?? process.env;
  return command(
    env.ComSpec ?? env.COMSPEC ?? process.env.ComSpec ?? 'cmd.exe',
    ['/d', '/s', '/v:off', '/c', '""%STACKFORGE_MAVEN_WRAPPER%" ' + args.join(' ') + '"'],
    { ...options, env: { ...env, STACKFORGE_MAVEN_WRAPPER: wrapper }, windowsVerbatimArguments: true }
  );
}

export async function installMavenDependencies(options, command = run) {
  for (let attempt = 1; ; attempt++) {
    throwIfCancelled(options?.signal);
    try {
      return await maven(['-B', '-DskipTests', 'dependency:go-offline'], options, command);
    } catch (error) {
      throwIfCancelled(options?.signal);
      // The Wrapper may report only the downloader and distribution URL.
      const downloadFailure =
        /(?:wget|curl): Failed to fetch https?:\/\/[^\s]+\/apache-maven-[^\s]+-bin\.(?:zip|tar\.gz)/i.test(
          error.message
        );
      if (attempt >= 3 || error.name === 'AbortError' || !downloadFailure) throw error;
      options?.log?.('Maven Wrapper distribution download failed. Retrying…\n');
      await delay(2000 * attempt, undefined, { signal: options?.signal });
    }
  }
}

export async function installUvDependencies(options, command = run) {
  const cwd = await realpath(options.cwd);
  const existing = await dependencyDirectory(join(cwd, '.venv'));
  return command('uv', ['sync', '--project', cwd, ...(existing ? ['--reinstall'] : [])], {
    ...options,
    cwd,
    env: { ...process.env, ...options.env, UV_PROJECT_ENVIRONMENT: '.venv', UV_VENV_RELOCATABLE: '1' }
  });
}

export function restoreDotnetDependencies(options, command = run) {
  return command('dotnet', ['restore', 'StackForge.slnx'], options);
}
