import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { run, throwIfCancelled } from '../../platform/process.mjs';

const privateDirectoryAcl = `$ErrorActionPreference = 'Stop'
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [System.Security.AccessControl.DirectorySecurity]::new()
$acl.SetOwner($identity)
$acl.SetAccessRuleProtection($true, $false)
$rule = [System.Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')
$acl.AddAccessRule($rule)
[System.IO.Directory]::SetAccessControl($env:STACKFORGE_PRIVATE_DATABASE_DIRECTORY, $acl)`;

export async function restrictNativeDirectory(folder, command = run, signal) {
  if (process.platform !== 'win32') return;
  const script = Buffer.from(privateDirectoryAcl, 'utf16le').toString('base64');
  await command('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
    env: { ...process.env, STACKFORGE_PRIVATE_DATABASE_DIRECTORY: folder },
    signal,
    timeout: 10000
  });
}

/** @template T @param {string} directory @param {string} content @param {(path: string) => Promise<T>} action @param {{ command?: typeof import('../../platform/process.mjs').run, signal?: AbortSignal }} [options] */
export async function withNativeBootstrapFile(directory, content, action, { command = run, signal } = {}) {
  throwIfCancelled(signal);
  const folder = await mkdtemp(join(directory, 'bootstrap-'));
  const file = join(folder, 'configuration');
  try {
    await restrictNativeDirectory(folder, command, signal);
    throwIfCancelled(signal);
    await writeFile(file, content, { flag: 'wx', mode: 0o600, flush: true });
    return await action(file);
  } finally {
    await unlink(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    await rmdir(folder);
  }
}
