import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeAtomicFile } from '../../platform/atomic-file.mjs';
import { run } from '../../platform/process.mjs';

const unavailable = 'The operating system credential store is unavailable.';
const referenceId = /^[a-f0-9-]{36}$/;
const windowsScript = method => `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())
$scope=[System.Security.Cryptography.DataProtectionScope]::CurrentUser
$protected=[System.Security.Cryptography.ProtectedData]::${method}($bytes,$null,$scope)
[Console]::Write([Convert]::ToBase64String($protected))`;

export function databaseVault(directory, { command = run, platform = process.platform } = {}) {
  async function windows(method, input) {
    const encoded = Buffer.from(windowsScript(method), 'utf16le').toString('base64');
    return (
      await command('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        input: Buffer.from(input),
        stdoutOnly: true,
        stdoutLimit: 64 * 1024,
        timeout: 25000
      })
    ).trim();
  }
  function labels(id) {
    return ['application', 'StackForge', 'profile', id];
  }
  async function readDarwin(id) {
    const raw = (
      await command('/usr/bin/security', ['find-generic-password', '-s', 'StackForge', '-a', id, '-w'], {
        timeout: 8000,
        stdoutOnly: true,
        stdoutLimit: 64 * 1024
      })
    ).trim();
    if (!raw || !/^[\w+/=]+$/.test(raw)) throw new Error();
    return Buffer.from(raw, 'base64').toString('utf8');
  }
  async function deleteDarwin(id) {
    try {
      await command('/usr/bin/security', ['delete-generic-password', '-s', 'StackForge', '-a', id], {
        timeout: 8000
      });
    } catch (error) {
      const code = error && typeof error === 'object' && 'exitCode' in error ? error.exitCode : undefined;
      const message = error instanceof Error ? error.message : '';
      if (code !== 44 && !/could not be found/i.test(message)) throw error;
    }
  }
  return {
    async save(password) {
      const id = randomUUID();
      try {
        if (platform === 'win32' && directory) {
          const blob = await windows('Protect', Buffer.from(password).toString('base64'));
          if (!blob || !/^[\w+/=]+$/.test(blob)) throw new Error();
          await writeAtomicFile(join(directory, id), blob, { mode: 0o600, dirMode: 0o700 });
        } else if (platform === 'darwin' && directory) {
          const encoded = Buffer.from(password, 'utf8').toString('base64');
          const output = await command('/usr/bin/security', ['-i'], {
            input: Buffer.from(
              `add-generic-password -U -a ${id} -s StackForge -l "StackForge database" -w ${encoded}\n`
            ),
            timeout: 8000
          });
          if ((output ?? '').trim()) throw new Error();
          let matched = false;
          try {
            matched = (await readDarwin(id)) === password;
          } catch {
            await deleteDarwin(id).catch(() => {});
            throw new Error();
          }
          if (!matched) {
            await deleteDarwin(id).catch(() => {});
            throw new Error();
          }
        } else if (platform === 'linux' && directory) {
          await command('secret-tool', ['store', '--label=StackForge database', ...labels(id)], {
            input: Buffer.from(password),
            timeout: 8000
          });
        } else throw new Error();
        return id;
      } catch {
        throw new Error(unavailable);
      }
    },
    async read(id) {
      if (!directory || !referenceId.test(id ?? '')) throw new Error(unavailable);
      try {
        if (platform === 'win32')
          return Buffer.from(
            await windows('Unprotect', await readFile(join(directory, id), 'utf8')),
            'base64'
          ).toString();
        if (platform === 'darwin') return await readDarwin(id);
        if (platform === 'linux')
          return (
            await command('secret-tool', ['lookup', ...labels(id)], {
              timeout: 8000,
              stdoutOnly: true,
              stdoutLimit: 4096
            })
          ).replace(/\r?\n$/, '');
      } catch {
        /* Never expose native store output. */
      }
      throw new Error(unavailable);
    },
    async remove(id) {
      if (!directory || !referenceId.test(id ?? '')) return;
      try {
        if (platform === 'win32') await rm(join(directory, id), { force: true });
        if (platform === 'darwin') await deleteDarwin(id);
        if (platform === 'linux') await command('secret-tool', ['clear', ...labels(id)], { timeout: 8000 });
      } catch {
        throw new Error(unavailable);
      }
    }
  };
}
