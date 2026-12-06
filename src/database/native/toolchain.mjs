import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { absoluteDirectory, findPathExecutable } from '../../platform/paths.mjs';
import { run, throwIfCancelled } from '../../platform/process.mjs';
import { projectPathKey } from '../../platform/paths.mjs';

const engines = {
  postgres: { server: 'postgres', initialize: 'initdb', control: 'pg_ctl', client: 'psql' },
  mysql: { server: 'mysqld', client: 'mysql', control: 'mysqladmin' }
};
const archiveTools = { postgres: ['pg_dump', 'pg_restore'], mysql: ['mysqldump'] };
export const nativeVersionFamily = (engine, version) =>
  version
    ?.split('.')
    .slice(0, engine === 'mysql' ? 2 : 1)
    .join('.');

export function nativeDatabaseEnvironment(environment = process.env) {
  return {
    ...Object.fromEntries(Object.entries(environment).filter(([key]) => !/^(?:PG|MYSQL|MARIADB)/i.test(key))),
    LC_ALL: 'C'
  };
}

function versionOf(engine, output) {
  if (engine === 'postgres') return /\(PostgreSQL\)\s+(\d+\.\d+(?:\.\d+)?)\b/.exec(output)?.[1];
  if (/MariaDB|Percona/i.test(output)) return;
  return /\b(?:Ver|Distrib)\s+(\d+\.\d+\.\d+)\b/i.exec(output)?.[1];
}

function supported(engine, version) {
  const [major, minor] = version?.split('.').map(Number) ?? [];
  return engine === 'postgres' ? [16, 17, 18].includes(major) : major === 8 && [0, 4].includes(minor);
}

function knownDirectories(engine, platform, environment) {
  if (platform === 'win32') {
    const vendor =
      engine === 'postgres' ? ['PostgreSQL', '18', '17', '16'] : ['MySQL', 'MySQL Server 8.4', 'MySQL Server 8.0'];
    return [
      engine === 'postgres' ? environment.PGBIN : undefined,
      ...[environment.ProgramFiles, environment.PROGRAMFILES, 'C:\\Program Files']
        .filter(Boolean)
        .flatMap(root => vendor.slice(1).map(version => join(root, vendor[0], version, 'bin')))
    ];
  }
  return engine === 'postgres'
    ? [environment.PGBIN, ...[18, 17, 16].map(version => '/usr/lib/postgresql/' + version + '/bin')]
    : ['/usr/sbin', '/usr/bin', '/usr/local/mysql/bin'];
}

/** @param {string} engine @param {{ binDirectory?: string, command?: typeof import('../../platform/process.mjs').run, env?: NodeJS.ProcessEnv, signal?: AbortSignal }} [options] */
export async function findNativeDatabaseTools(
  engine,
  { binDirectory, command = run, env = process.env, signal } = {}
) {
  const platform = process.platform;
  if (!['win32', 'linux'].includes(platform) || !Object.hasOwn(engines, engine)) return { status: 'unsupported' };
  const names = engines[engine];
  const extension = platform === 'win32' ? '.exe' : '';
  const selected = binDirectory !== undefined ? absoluteDirectory(binDirectory) : undefined;
  const fromPath = selected ? undefined : await findPathExecutable(names.server + extension, { env });
  const directories = selected
    ? [selected]
    : [...new Set([fromPath && dirname(fromPath), ...knownDirectories(engine, platform, env)].filter(Boolean))];
  let found = false;
  let unverified = false;
  for (const candidate of directories) {
    throwIfCancelled(signal);
    let directory;
    try {
      directory = await realpath(absoluteDirectory(candidate));
    } catch {
      continue;
    }
    const archives = archiveTools[engine];
    const files = await Promise.all(
      [...Object.entries(names), ...archives.map(name => [name, name])].map(async ([role, name]) => {
        const locations = [directory];
        if (
          platform === 'linux' &&
          engine === 'mysql' &&
          ['sbin', 'bin'].includes(basename(directory)) &&
          role !== 'server'
        ) {
          locations.push(join(dirname(directory), 'bin'));
        }
        for (const folder of new Set(locations)) {
          const path = join(folder, name + extension);
          const metadata = await lstat(path, { bigint: true }).catch(() => null);
          if (
            !metadata?.isFile() ||
            metadata.ino === 0n ||
            projectPathKey(await realpath(path).catch(() => '')) !== projectPathKey(path)
          )
            continue;
          if (role === 'server') found = true;
          try {
            const output = await command(
              path,
              engine === 'mysql' ? ['--no-defaults', '--version'] : ['--version'],
              { env: nativeDatabaseEnvironment(env), signal, timeout: 15000, stdoutOnly: true }
            );
            return {
              role,
              path,
              version: versionOf(engine, output),
              signature: [metadata.dev, metadata.ino, metadata.mtimeNs, metadata.size].map(String)
            };
          } catch (error) {
            if (error.name === 'AbortError') throw error;
            if (!archives.includes(role)) unverified = true;
          }
        }
      })
    );
    const server = files.find(file => file?.role === 'server');
    const required = files.slice(0, Object.keys(names).length);
    if (!supported(engine, server?.version) || required.some(file => !file || file.version !== server.version))
      continue;
    const usable = files.filter(file => file?.version === server.version);
    const identity = createHash('sha256').update(JSON.stringify(required)).digest('hex');
    return {
      status: 'ready',
      directory,
      version: server.version,
      identity,
      programs: Object.fromEntries(usable.map(({ role, path }) => [role, path]))
    };
  }
  return { status: !found ? 'missing' : unverified ? 'unverified' : 'incompatible' };
}
