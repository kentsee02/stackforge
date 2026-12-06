import { randomBytes } from 'node:crypto';
import { lstat, open, realpath, unlink } from 'node:fs/promises';
import { win32 as windows } from 'node:path';

const invalidPath = 'Choose an existing private folder on a local NTFS drive for SQL Server backups.';
const unverified = 'Could not verify a native Windows SQL Server service on the selected loopback port.';
const aclError =
  'Restrict the backup folder to your Windows account, administrators, SYSTEM, and the SQL Server service SID.';
const parentError =
  'Choose a backup folder whose parent directories are protected against replacement by other Windows accounts.';
const moved = 'The SQL Server backup folder or file changed during the operation.';
const sameFile = (first, second) => first.dev === second.dev && first.ino === second.ino;

export function windowsSqlServerPath(path) {
  if (
    typeof path !== 'string' ||
    path.length > 214 ||
    !/^[a-z]:\\[^\\]/i.test(path) ||
    /[<>:"/|?*\x00-\x1f]/.test(path.slice(2))
  )
    return;
  const trimmed = path.replace(/\\$/, '');
  return windows.normalize(trimmed) === trimmed &&
    trimmed
      .split('\\')
      .slice(1)
      .every(part => part && !/[. ]$/.test(part))
    ? trimmed
    : undefined;
}

const inspect = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  $processId = [int]$env:STACKFORGE_SQL_PID
  $port = [int]$env:STACKFORGE_SQL_PORT
  $service = $env:STACKFORGE_SQL_SERVICE
  if ($processId -lt 1 -or $service -notmatch '^MSSQL(SERVER|\$[A-Za-z0-9_]+)$') { 'INSTANCE'; exit }
  $system = [Environment]::GetFolderPath([Environment+SpecialFolder]::System)
  $details = & ([IO.Path]::Combine($system, 'sc.exe')) queryex $service
  if ($LASTEXITCODE -ne 0 -or -not ($details -match ('^\s*PID\s*:\s*' + $processId + '\s*$'))) { 'INSTANCE'; exit }
  if ($env:STACKFORGE_SQL_HOST -eq '::1') { $local = @('[::1]', '[::]'); $remote = '[::]:0' }
  else { $local = @('127.0.0.1', '0.0.0.0'); $remote = '0.0.0.0:0' }
  $listeners = & ([IO.Path]::Combine($system, 'netstat.exe')) -a -n -o
  if ($LASTEXITCODE -ne 0) { 'INSTANCE'; exit }
  $expectedLocal = @($local | ForEach-Object { $_ + ':' + $port })
  $match = $false
  foreach ($line in $listeners) {
    $fields = $line.Trim() -split '\s+'
    if ($fields.Length -eq 5 -and $fields[0] -eq 'TCP' -and $fields[1] -in $expectedLocal -and
      $fields[2] -eq $remote -and $fields[4] -eq [string]$processId) { $match = $true; break }
  }
  if (!$match) { 'INSTANCE'; exit }
  $sid = ([Security.Principal.NTAccount]::new('NT SERVICE', $service)).Translate([Security.Principal.SecurityIdentifier]).Value
} catch { 'INSTANCE'; exit }
try {
  $directory = [IO.DirectoryInfo]::new($env:STACKFORGE_SQL_DIRECTORY)
  $drive = [IO.DriveInfo]::new($directory.Root.FullName)
  if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS') { 'DIRECTORY'; exit }
  for ($item = $directory; $null -ne $item; $item = $item.Parent) {
    if (-not $item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { 'DIRECTORY'; exit }
  }
  $acl = [IO.Directory]::GetAccessControl($directory.FullName)
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $trusted = @($user, 'S-1-5-18', 'S-1-5-32-544', $sid)
  $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  $untrusted = @($rules | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $trusted })
  if (-not $acl.AreAccessRulesProtected -or $owner -notin $trusted -or $untrusted.Count) {
    'ACL|protected=' + $acl.AreAccessRulesProtected + '; owner=' + $owner + '; user=' + $user + '; unexpected=' + ($untrusted.IdentityReference.Value -join ',')
    exit
  }
  $parentTrusted = $trusted + 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
  $replaceRights = [Security.AccessControl.FileSystemRights]'Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
  for ($item = $directory.Parent; $null -ne $item; $item = $item.Parent) {
    $parentAcl = [IO.Directory]::GetAccessControl($item.FullName)
    if ($parentAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $parentTrusted -or @(
      $parentAcl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object {
        $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $parentTrusted -and
        -not ($_.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -and
        ($_.FileSystemRights -band $replaceRights)
      }).Count) { 'PARENT'; exit }
  }
  'OK|' + $sid
} catch { 'ACL|' + $_.Exception.Message }
`;

export async function windowsSqlServerStorage({ directory, host, port, pid, serviceName, command, signal }) {
  const path = windowsSqlServerPath(directory);
  if (!path) throw new Error(invalidPath);
  const claimed = await lstat(path, { bigint: true }).catch(() => undefined);
  if (
    !claimed?.isDirectory() ||
    claimed.isSymbolicLink() ||
    !claimed.ino ||
    (await realpath(path)).toLowerCase() !== path.toLowerCase()
  )
    throw new Error(invalidPath);
  async function verify() {
    const status = (
      await command(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(inspect, 'utf16le').toString('base64')],
        {
          env: {
            ...process.env,
            STACKFORGE_SQL_DIRECTORY: path,
            STACKFORGE_SQL_HOST: host,
            STACKFORGE_SQL_PORT: String(port),
            STACKFORGE_SQL_PID: String(pid),
            STACKFORGE_SQL_SERVICE: serviceName
          },
          signal,
          stdoutOnly: true,
          timeout: 15000
        }
      ).catch(error => {
        if (error.name === 'AbortError') throw error;
        throw new Error(unverified);
      })
    ).trim();
    if (status === 'DIRECTORY') throw new Error(invalidPath);
    if (status.startsWith('ACL|')) throw new Error(aclError);
    if (status === 'PARENT') throw new Error(parentError);
    if (!/^OK\|S-1-5-80(?:-\d+){5}$/.test(status)) throw new Error(unverified);
    const current = await lstat(path, { bigint: true });
    if (!current.isDirectory() || current.isSymbolicLink() || !sameFile(claimed, current)) throw new Error(moved);
    return status;
  }
  const service = await verify();
  return {
    identity: [path.toLowerCase(), claimed.dev.toString(), claimed.ino.toString(), service],
    async verify() {
      if ((await verify()) !== service) throw new Error(unverified);
    },
    async use(data, task) {
      if ((await verify()) !== service) throw new Error(unverified);
      const file = windows.join(path, `stackforge-${randomBytes(16).toString('hex')}.bak`);
      const handle = await open(file, 'wx+').catch(() => {
        throw new Error('StackForge could not write to the SQL Server backup folder.');
      });
      const identity = await handle.stat({ bigint: true }).catch(async error => {
        await handle.close();
        throw error;
      });
      const check = async () => {
        const current = await lstat(file, { bigint: true });
        if (!current.isFile() || current.nlink !== 1n || !sameFile(identity, current)) throw new Error(moved);
        return current;
      };
      try {
        if (data) await handle.writeFile(data);
        await handle.close();
        await check();
        return await task(file, async limit => {
          const current = await check();
          if (current.size < 1n || current.size > BigInt(limit))
            throw new Error('Choose a SQL Server StackForge backup up to 64 MiB.');
          const reader = await open(file, 'r');
          try {
            if (!sameFile(identity, await reader.stat({ bigint: true }))) throw new Error(moved);
            const bytes = Buffer.alloc(Number(current.size));
            let offset = 0;
            while (offset < bytes.length) {
              const { bytesRead } = await reader.read(bytes, offset, bytes.length - offset, offset);
              if (!bytesRead) throw new Error(moved);
              offset += bytesRead;
            }
            if ((await reader.stat({ bigint: true })).size !== current.size) throw new Error(moved);
            return bytes;
          } finally {
            await reader.close();
          }
        });
      } finally {
        await handle.close().catch(() => {});
        const parent = await lstat(path, { bigint: true }).catch(() => undefined);
        if (
          parent?.isDirectory() &&
          !parent.isSymbolicLink() &&
          sameFile(claimed, parent) &&
          (await check().catch(() => undefined))
        ) {
          await unlink(file).catch(() => {});
        }
      }
    }
  };
}
