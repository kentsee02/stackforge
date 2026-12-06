// @ts-check
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { samePath } from '../platform/paths.mjs';
import { databaseKey, databaseName } from './discovery.mjs';
import { localSession } from './adapters/local.mjs';

/** @typedef {import('../contracts/project-record.mjs').ProjectRecord} ProjectRecord */
/** @typedef {import('./resource-record.mjs').DatabaseBinding} DatabaseBinding */
/** @typedef {{ engine: 'postgres' | 'mysql', host: string, port: number, name: string }} InitializationTarget */
/** @typedef {{ name: string, columns: string[], file: string }} MigrationTable */
/** @typedef {'create' | 'schema'} InitializationStep */
/** @typedef {'cancelled' | 'failed' | 'succeeded'} MigrationStatus */
/** @typedef {Awaited<ReturnType<ReturnType<typeof localSession>['inspect']>>} DatabaseState */
/**
 * @typedef {object} MigrationPlan
 * @property {string} id
 * @property {InitializationStep[]} steps
 * @property {boolean} exists
 * @property {boolean | undefined} empty
 * @property {string | undefined} version
 * @property {boolean} verified
 * @property {DatabaseState['permissions']} permissions
 * @property {{ file: string, table: string, columns: string[] }[]} migrations
 */
/**
 * @typedef {object} InitializationOptions
 * @property {Pick<ProjectRecord, 'id' | 'path'>} project
 * @property {Pick<DatabaseBinding, 'instanceId'>} binding
 * @property {InitializationTarget} target
 * @property {{ user: string, password?: string }} credentials
 * @property {Parameters<typeof localSession>[2]} [command]
 * @property {AbortSignal} [signal]
 * @property {boolean} [schema]
 */
/**
 * @typedef {InitializationOptions & {
 *   id: string, confirmName: string, revalidate: () => Promise<unknown>,
 *   recordMigration: (digest: string, status: MigrationStatus) => Promise<unknown>,
 *   recordVerification?: (state: DatabaseState) => Promise<unknown>
 * }} ConfirmedInitialization
 */

const changed = 'The initialization plan changed. Preview the database initialization again.';
const unsupported = 'Use reviewed CREATE TABLE statements in database/migrations for automatic initialization.';
const columnType =
  /^(?:smallint|integer|int|bigint|boolean|bool|text|date|timestamp|datetime|(?:var)?char\([1-9]\d{0,3}\)|decimal\([1-9]\d?,\s*\d{1,2}\))$/i;
const column =
  /^([a-z][a-z\d_]{0,62})\s+((?:var)?char\(\d+\)|decimal\(\d+,\s*\d+\)|[a-z]+)((?:\s+(?:NOT NULL|NULL|PRIMARY KEY|UNIQUE))*)$/i;

/** @param {string} text @param {InitializationTarget["engine"]} engine @param {string} filename @returns {MigrationTable[]} */
function migrationTables(text, engine, filename) {
  const tables = [];
  for (const sql of text
    .replace(/^\s*--[^\r\n]*$/gm, '')
    .split(';')
    .map(item => item.trim())
    .filter(Boolean)) {
    const match = /^CREATE\s+TABLE\s+([a-z][a-z\d_]{0,62})\s*\(([\s\S]+)\)$/i.exec(sql);
    if (!match) throw new Error(unsupported);
    const columns = match[2].split(/,(?![^()]*\))/).map(line => {
      const item = column.exec(line.trim().replace(/\s+/g, ' '));
      if (!item || !columnType.test(item[2])) throw new Error(unsupported);
      const [, name, type, flags] = item;
      const quote = engine === 'postgres' ? '"' : '`';
      return `${quote}${name.toLowerCase()}${quote} ${type}${flags}`;
    });
    tables.push({ name: match[1].toLowerCase(), columns, file: filename });
  }
  return tables;
}

/** @param {string} root @param {InitializationTarget["engine"]} engine */
async function readMigrations(root, engine) {
  const directory = join(root, 'database', 'migrations');
  let files;
  try {
    if (!samePath(await realpath(directory), directory)) throw new Error(unsupported);
    files = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw new Error(unsupported);
  }
  const sqlFiles = files.filter(file => file.name.endsWith('.sql'));
  if (sqlFiles.length > 24) throw new Error(unsupported);
  const batches = await Promise.all(
    sqlFiles
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(async file => {
        if (!file.isFile() || !/^[a-z\d_-]{1,80}\.sql$/i.test(file.name)) throw new Error(unsupported);
        const path = join(directory, file.name);
        if ((await lstat(path)).size > 16_384 || !samePath(await realpath(path), path))
          throw new Error(unsupported);
        return migrationTables(await readFile(path, 'utf8'), engine, file.name);
      })
  );
  const tables = batches.flat();
  if (tables.length > 100 || new Set(tables.map(item => item.name)).size !== tables.length)
    throw new Error(unsupported);
  return tables;
}

/** @param {InitializationOptions} options */
export async function initializationPlan({
  project,
  binding,
  target,
  credentials,
  command,
  signal,
  schema = false
}) {
  const session = localSession(target, credentials, command, signal);
  const state = await session.inspect();
  const tables = schema ? await readMigrations(project.path, target.engine) : [];
  /** @type {InitializationStep[]} */
  const steps = [];
  if (!state.exists && state.permissions.create) steps.push('create');
  if (
    tables.length &&
    (state.exists ? state.permissions.initialize : state.permissions.create && state.permissions.inspectSchema)
  )
    steps.push('schema');
  const id = databaseKey(
    project.id,
    project.path,
    binding.instanceId,
    target,
    credentials.user,
    state.fingerprint,
    state.exists,
    state.empty,
    steps,
    tables
  );
  return { session, tables, id, state, steps };
}

/** @param {Awaited<ReturnType<typeof initializationPlan>>} plan @returns {MigrationPlan} */
export function publicInitializationPlan(plan) {
  const {
    id,
    steps,
    state: { exists, empty, version, permissions, fingerprint },
    tables
  } = plan;
  return {
    id,
    steps,
    exists,
    empty,
    version,
    verified: Boolean(fingerprint),
    permissions,
    migrations: tables.map(({ file, name, columns }) => ({ file, table: name, columns }))
  };
}

/** @param {ConfirmedInitialization} input */
export async function executeInitialization({
  project,
  binding,
  target,
  credentials,
  command,
  signal,
  id,
  confirmName,
  schema,
  recordMigration,
  revalidate,
  recordVerification = async () => {}
}) {
  if (target.name !== confirmName || !databaseName.test(confirmName))
    throw new Error('Type the exact database name to confirm initialization.');
  const plan = await initializationPlan({ project, binding, target, credentials, command, signal, schema });
  if (plan.id !== id || !plan.steps.length || !plan.state.fingerprint) throw new Error(changed);
  const { session, tables, state } = plan;
  const check = async () => {
    await revalidate();
    const current = await session.inspect();
    if (current.fingerprint !== state.fingerprint) throw new Error(changed);
    return current;
  };
  if (plan.steps.includes('create')) {
    const current = await check();
    if (current.exists || !current.permissions.create) throw new Error(changed);
    const existsMessage = 'The database could not be created. Refresh the plan before retrying.';
    try {
      await session.query(session.guardedCreate(state.serverIdentity));
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw new Error(existsMessage);
    }
  }
  const current = await check();
  if (!current.exists) throw new Error('StackForge could not verify the initialized database.');
  if (!plan.steps.includes('schema')) {
    await recordVerification(current);
    return {
      initialized: true,
      schema: current.empty === true ? 'empty' : current.empty === false ? 'present' : 'unknown'
    };
  }
  if (!current.empty || !current.permissions.initialize) throw new Error(changed);
  const digest = databaseKey(tables);
  const postgres = target.engine === 'postgres';
  const statements = tables
    .map(
      ({ name, columns }) =>
        `CREATE TABLE ${postgres ? 'public.' : ''}${session.quote(name)} (${columns.join(', ')});`
    )
    .join('\n');
  try {
    await session.query(session.guardedSchema(state.serverIdentity, statements), target.name);
    const after = await check();
    if (after.empty) throw new Error(changed);
    const list = tables.map(table => `'${table.name}'`).join(', ');
    const tableCount = await session.query(
      `SELECT COUNT(DISTINCT table_name) FROM information_schema.tables
      WHERE table_schema = ${postgres ? "'public'" : 'DATABASE()'} AND table_type='BASE TABLE' AND table_name IN (${list});`,
      target.name
    );
    if (Number(tableCount) !== tables.length) throw new Error(changed);
    await recordVerification(after);
  } catch (error) {
    await recordMigration(digest, error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'failed');
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new Error('Schema initialization did not finish. Review the database before retrying.');
  }
  await recordMigration(digest, 'succeeded');
  return { initialized: true, schema: 'verified' };
}
