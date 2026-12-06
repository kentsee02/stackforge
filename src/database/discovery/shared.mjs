import { createHash } from 'node:crypto';
import { opendir, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isIP } from 'node:net';
import { samePath } from '../../platform/paths.mjs';
import { localText } from '../../workspace/repository/project-detection.mjs';

export const databaseKey = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const sqlName = /^[a-zA-Z][a-zA-Z0-9_]{0,62}$/;
export const databaseName = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,62}$/;
export const engineNames = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  sqlite: 'SQLite',
  sqlserver: 'SQL Server',
  mongodb: 'MongoDB',
  redis: 'Redis'
};
export const engines = Object.assign(Object.create(null), {
  postgres: 'postgres',
  postgresql: 'postgres',
  mysql: 'mysql',
  mariadb: 'mysql',
  sqlite: 'sqlite',
  sqlite3: 'sqlite',
  sqlserver: 'sqlserver',
  mssql: 'sqlserver',
  mongodb: 'mongodb',
  'mongodb+srv': 'mongodb',
  redis: 'redis',
  rediss: 'redis'
});
export const ports = { postgres: 5432, mysql: 3306, sqlserver: 1433, mongodb: 27017, redis: 6379 };
export const sqlalchemyScheme = /^(postgres(?:ql)?|mysql)\+[a-z][a-z0-9_]*$/i;
export const placeholder =
  /(?:\$\{|\{\{|<[^>]+>|\b(?:changeme|placeholder|replace[_-]?(?:me|with)|your[_-](?:host|database|db|password)|example\.com)\b)/i;
export const clean = value =>
  String(value ?? '')
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2');
export const validHost = host =>
  host && (isIP(host) || /^(?=.{1,253}$)[a-z\d]+(?:[a-z\d.-]*[a-z\d])?$/i.test(host)) && !placeholder.test(host);
export const boundedPort = value =>
  Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 65535 ? Number(value) : undefined;
export const pathLabel = (folder, file) => (folder === '.' ? file : `${folder}/${file}`);

const editSalt = databaseKey(process.pid, process.hrtime.bigint().toString());

export function environmentRevision(stat, variable) {
  return databaseKey(
    editSalt,
    variable,
    ...[stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs, stat.mtimeNs, stat.size].map(String)
  );
}

/** @returns {{ engine?: string, status?: string, host?: string, port?: number, name?: string, path?: string, variant?: string }} */
export function connection(value, fallback, template) {
  const text = clean(value).replace(/^jdbc:/i, '');
  const protocol = /^([a-z\d+]+):/i.exec(text)?.[1]?.toLowerCase();
  const dialect = sqlalchemyScheme.exec(/^[\w+]+(?=:)/.exec(text)?.[0] ?? '')?.[1]?.toLowerCase();
  const byProtocol = engines[protocol === 'file' ? 'sqlite' : protocol] ?? engines[dialect];
  const engine = byProtocol ?? fallback;
  if (!engine) return {};
  if (!text) return { engine, status: 'missing' };
  let decoded = text;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    /* Leave malformed escapes ambiguous below. */
  }
  const incomplete = placeholder.test(decoded);
  if (template || (incomplete && !['mongodb', 'redis'].includes(protocol)))
    return { engine, status: 'placeholder' };
  if (protocol && !byProtocol) return { engine, status: 'ambiguous' };
  if (engine === 'sqlite') {
    const path = text.replace(/^(?:sqlite(?:3)?|file):(?:\/\/\/)?/i, '');
    return { engine, path, status: 'configured' };
  }
  try {
    const url = new URL(dialect ? text.replace(/^[^:]+/, dialect) : text);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const port = url.port ? boundedPort(url.port) : ports[engine];
    const name = decodeURIComponent(url.pathname.replace(/^\//, '')) || (engine === 'redis' ? '0' : '');
    if (
      validHost(host) &&
      port &&
      (!name || (databaseName.test(name) && (!incomplete || !placeholder.test(name))))
    ) {
      return {
        engine,
        host,
        port,
        ...(name && { name }),
        ...(protocol === 'mariadb' && { variant: 'mariadb' }),
        status: incomplete ? 'placeholder' : 'configured'
      };
    }
  } catch {
    /* A declaration can be incomplete or use a dynamic connection string. */
  }
  return { engine, status: incomplete ? 'placeholder' : 'ambiguous' };
}

export function databaseConnectionValue(value, engine) {
  if (typeof value !== 'string' || value.length > 4096) return;
  const url = value.trim();
  if (!/^(?:postgres(?:ql)?|mysql|mongodb|redis):\/\//i.test(url) || /[\s\u0000-\u001f\u007f'"$#]/.test(url))
    return;
  const target = connection(url);
  if (target.engine !== engine || target.status !== 'configured' || !target.name) return;
  if (engine === 'mongodb' || engine === 'redis') {
    const parsed = new URL(url);
    if (target.host !== '127.0.0.1' || parsed.username !== 'stackforge' || !/^[a-f\d]{48}$/.test(parsed.password))
      return;
    if (engine === 'redis' && !parsed.search && parsed.pathname === '/0') return url;
    if (
      engine === 'mongodb' &&
      [...parsed.searchParams].length === 1 &&
      parsed.searchParams.get('authSource') === target.name
    )
      return url;
    return;
  }
  const options = [...new URL(url).searchParams.keys()].map(key => key.toLowerCase());
  if (!options.some(key => ['host', 'hostaddr', 'port', 'dbname', 'database', 'service'].includes(key)))
    return url;
}

export function sqlitePath(value, directory) {
  if (!value || value === ':memory:' || isAbsolute(value) || /[?:#<>\u0000-\u001f]/u.test(value)) return;
  const parts = pathLabel(directory, value.replaceAll('\\', '/')).split('/');
  const path = [];
  for (const part of parts) {
    if (part === '..') {
      if (!path.length) return;
      path.pop();
    } else if (part && part !== '.') path.push(part);
  }
  if (/\.(?:db|sqlite3?)$/i.test(path.at(-1) ?? '')) return path.join('/');
}

export async function projectText(folder, file) {
  const path = join(folder, file);
  return samePath(await realpath(path).catch(() => ''), path) ? localText(folder, file) : '';
}

export async function boundedFiles(folder) {
  const files = [];
  const listing = await opendir(folder).catch(() => null);
  if (!listing) return { files, limited: true };
  let entries = 0;
  try {
    for await (const entry of listing) {
      if (++entries > 512) break;
      if (entry.isFile()) files.push(entry.name);
    }
  } catch {
    return { files: files.sort(), limited: true };
  }
  return { files: files.sort(), limited: entries > 512 };
}
