import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, rmdirSync, unlinkSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const source = fileURLToPath(new URL('./windows-npm.cs', import.meta.url));
const cachedPattern = /^windows-npm-[a-f0-9]{16}\.exe$/;
let build;

const isValidBinary = file =>
  stat(file).then(
    info => info.isFile() && info.size > 0,
    () => false
  );

function findCompiler() {
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
  return (
    systemRoot &&
    ['Framework64', 'Framework']
      .map(folder => join(systemRoot, 'Microsoft.NET', folder, 'v4.0.30319', 'csc.exe'))
      .find(existsSync)
  );
}

/**
 * @param {{
 *   cacheDir?: string,
 *   sourceFile?: string,
 *   compilerPath?: string,
 *   executeCommand?: (file: string, args: string[], options: { cwd: string, timeout: number, windowsHide: boolean }) => Promise<unknown>,
 *   renameFile?: typeof rename
 * }} [options]
 */
export async function resolveWindowsNpmBinary({
  cacheDir = join(root, '.stackforge', 'bin'),
  sourceFile = source,
  compilerPath = undefined,
  executeCommand = execute,
  renameFile = rename
} = {}) {
  const compiler = compilerPath ?? findCompiler();
  if (!compiler)
    throw new Error(
      'Windows could not prepare safe npm cancellation. The Windows .NET Framework compiler is unavailable.'
    );
  const hash = createHash('sha256')
    .update(await readFile(sourceFile))
    .digest('hex')
    .slice(0, 16);
  const cachedName = `windows-npm-${hash}.exe`;
  const cached = join(cacheDir, cachedName);
  if (await isValidBinary(cached)) return cached;

  const compileTo = async (program, cwd, cleanupOnError) => {
    try {
      await executeCommand(
        compiler,
        ['/nologo', '/noconfig', '/target:exe', '/optimize+', '/out:' + program, sourceFile],
        {
          cwd,
          timeout: 20000,
          windowsHide: true
        }
      );
    } catch {
      await cleanupOnError();
      throw new Error(
        'Windows could not prepare safe npm cancellation. The process supervisor could not compile.'
      );
    }
  };

  let cacheAvailable = false;
  try {
    await mkdir(cacheDir, { recursive: true });
    cacheAvailable = true;
  } catch {
    /* Fall back to a temporary directory if the cache folder is not writable. */
  }
  if (cacheAvailable) {
    const tempOut = join(cacheDir, `windows-npm-${hash}.${process.pid}.${randomUUID()}.tmp.exe`);
    await compileTo(tempOut, cacheDir, () => unlink(tempOut).catch(() => {}));
    let ready = false;
    try {
      await renameFile(tempOut, cached);
      ready = true;
    } catch {
      await unlink(tempOut).catch(() => {});
      if (await isValidBinary(cached)) ready = true;
    }
    if (ready) {
      const entries = await readdir(cacheDir).catch(() => []);
      await Promise.all(
        entries
          .filter(name => cachedPattern.test(name) && name !== cachedName)
          .map(name => unlink(join(cacheDir, name)).catch(() => {}))
      );
      return cached;
    }
  }

  const directory = await mkdtemp(join(tmpdir(), 'stackforge-windows-npm-'));
  const program = join(directory, 'run-npm.exe');
  const cleanup = () => {
    try {
      unlinkSync(program);
    } catch {
      /* The compiler may have stopped before writing the executable. */
    }
    try {
      rmdirSync(directory);
    } catch {
      /* Windows may still be closing the helper. */
    }
  };
  await compileTo(program, directory, cleanup);
  process.once('exit', cleanup);
  return program;
}

function compile() {
  return resolveWindowsNpmBinary();
}

export async function windowsNpmSupervisor() {
  build ??= compile().catch(error => {
    build = undefined;
    throw error;
  });
  const program = await build;
  const name = 'Local\\StackForge.Npm.' + randomUUID();
  return {
    spawn(command, args, options) {
      return spawn(program, ['run', name, command, ...args], options);
    },
    async stop(child) {
      child.kill();
      // The npm root can exit before a descendant releases the original output pipes.
      try {
        await execute(program, ['cancel', name], { timeout: 10000, windowsHide: true });
      } catch {
        throw new Error('Windows could not verify cancellation of the npm process group.');
      }
    }
  };
}
