import { randomUUID } from 'node:crypto';
import { readFile, stat, realpath } from 'node:fs/promises';
import { isAbsolute, posix, win32 } from 'node:path';
import { databaseKey, databaseName } from '../discovery.mjs';
import { queryLocalSqlServer, sqlServerAuth } from '../adapters/sql-server-session.mjs';
import { sqlServerDatabaseGuid } from '../docker/sql-server-development.mjs';
import { s3RecoveryCredentials, s3RecoveryProfile, s3RecoveryStorage } from './s3-recovery-storage.mjs';
import {
  sqlServerAllocationLimit,
  sqlServerBackupFiles,
  sqlServerInventory,
  sqlServerRestoreSql
} from './sql-server-transfer.mjs';
import { nativeSqlServerVerifier } from './native-sql-server.mjs';
import { windowsSqlServerPath } from './windows-sql-server-storage.mjs';
import { backupLimit } from './docker-transfer.mjs';
import { sqlServerBackupSignature } from './payload.mjs';
import { throwIfCancelled } from '../../platform/process.mjs';

const unsupported = 'Remote recovery requires a self-managed SQL Server 2022 user database and a TLS hostname.';
const identityChanged = 'The remote SQL Server instance, catalog, or recovery destination changed.';
const fresh = 'Enter a new SQL Server database name that is different from the source.';
const terms = 'Accept the SQL Server Developer terms for the isolated Docker verification instance.';
const noAccess =
  'SQL Server could not access the recovery object. Check the server credential and storage permissions.';
const system = /^(master|model|msdb|tempdb)$/i;
const guid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const quote = value => "N'" + value.replaceAll("'", "''") + "'";
const ident = value => '[' + value.replaceAll(']', ']]') + ']';
const column = key =>
  `CONVERT(varchar(1024),CONVERT(varbinary(512),CONVERT(nvarchar(256),SERVERPROPERTY('${key}'))),2)`;
const chainingOff =
  "EXISTS(SELECT 1 FROM sys.configurations WHERE name='cross db ownership chaining' AND CONVERT(int,value_in_use)=0)";
const restricted = 'is_trustworthy_on=0 AND is_db_chaining_on=0 AND user_access=2';

export async function remoteSqlServerProfile(binding, { user, storage, ca }) {
  const { instance, server } = binding;
  if (
    instance.provider !== 'remote' ||
    instance.engine !== 'sqlserver' ||
    !databaseName.test(instance.name ?? '') ||
    system.test(instance.name) ||
    !/^(?=.{1,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]*$/i.test(server?.host ?? '') ||
    !Number.isInteger(server.port) ||
    server.port < 1 ||
    server.port > 65535 ||
    !sqlServerAuth({ user, password: 'validation' })
  )
    throw new Error(unsupported);
  const objectStore = s3RecoveryProfile(storage ?? {});
  if (ca) {
    const resolved = typeof ca === 'string' && isAbsolute(ca) && (await realpath(ca).catch(() => undefined));
    const file = resolved && (await stat(resolved).catch(() => undefined));
    if (!file?.isFile() || file.size < 1 || file.size > 1024 * 1024)
      throw new Error('Choose an absolute path to a trusted CA certificate file.');
    ca = resolved;
  }
  return {
    host: server.host,
    port: server.port,
    name: instance.name,
    user,
    storage: objectStore,
    ca: ca || undefined
  };
}

function recoveryDirectory(value) {
  if (!/^(?:[a-f\d]{4})+$/i.test(value ?? '')) return;
  const path = Buffer.from(value, 'hex').toString('utf16le');
  const nativeWindows = windowsSqlServerPath(path);
  if (nativeWindows) return { path: nativeWindows, join: win32.join };
  const clean = path.replace(/\/$/, '');
  if (
    clean.length <= 214 &&
    /^\/(?:[a-z\d_. -]+\/)*[a-z\d_. -]+$/i.test(clean) &&
    posix.normalize(clean) === clean
  ) {
    return { path: clean, join: posix.join };
  }
}

async function withCleanup(file, task) {
  let result;
  try {
    result = await task();
  } catch (error) {
    await file.remove().catch(() => {});
    throw error;
  }
  await file.remove();
  return result;
}

/** @param {Awaited<ReturnType<typeof remoteSqlServerProfile>>} profile @param {{ password: string, accessKey?: string, secretKey?: string }} secrets @param {{ command?: typeof import('../../platform/process.mjs').run, signal?: AbortSignal, catalog?: string, acceptTerms?: boolean, verifier?: typeof nativeSqlServerVerifier }} [options] */
export async function remoteSqlServerArchive(
  profile,
  secrets,
  { command, signal, catalog, acceptTerms, verifier = nativeSqlServerVerifier } = {}
) {
  const { host, port, name, user, storage: objectStore } = profile;
  const auth = sqlServerAuth({ user, password: secrets?.password });
  if (!auth) throw new Error('Enter a valid remote database password.');
  if (
    catalog &&
    (!databaseName.test(catalog) || system.test(catalog) || catalog.toLowerCase() === name.toLowerCase())
  )
    throw new Error(fresh);
  const credentials = s3RecoveryCredentials(secrets.accessKey, secrets.secretKey);
  const objectCA = profile.ca && (await readFile(profile.ca));
  const storage = s3RecoveryStorage(objectStore, credentials, { signal, ca: objectCA });
  const query = (database, sql, options) =>
    queryLocalSqlServer({ host, port, name: database }, auth, sql, {
      command,
      signal,
      trustServerCertificate: false,
      disableScripting: true,
      ...options
    });
  const source = (sql, options) => query(name, sql, options);
  const master = (sql, options) => query('master', sql, options);
  const instance =
    "CONVERT(varchar(256),CONVERT(varbinary(128),CONVERT(nvarchar(64),SERVERPROPERTY('ServerName'))),2)";
  function connectionProblem(error) {
    if (error.issue === 'tls')
      throw new Error('The SQL Server TLS certificate could not be verified for the configured hostname.');
    if (error.issue === 'client') throw new Error('Install sqlcmd and add it to PATH to check this database.');
    if (error.issue === 'authentication')
      throw new Error('SQL Server rejected the configured login. Check the user and password.');
    throw error;
  }
  async function readIdentity() {
    const result =
      await source(`SET NOCOUNT ON; SELECT SERVERPROPERTY('ProductVersion'), SERVERPROPERTY('EngineEdition'), DB_NAME(),
      ${instance}, CONVERT(int,SERVERPROPERTY('ProcessID')), ${sqlServerDatabaseGuid}, CONVERT(varchar(170),SUSER_SID(),2),
      CASE WHEN HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','BACKUP DATABASE')=1 AND HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','VIEW DEFINITION')=1 THEN 1 ELSE 0 END;`).catch(
        connectionProblem
      );
    const [build, edition, database, server, pid, databaseGuid, login, backup] = result.split('\t');
    const version = /^(16\.\d+\.\d+)(?:\.\d+)?$/.exec(build)?.[1];
    if (
      !version ||
      !['2', '3'].includes(edition) ||
      database !== name ||
      !/^(?:[a-f\d]{4}){1,64}$/i.test(server) ||
      !/^\d{1,10}$/.test(pid) ||
      !guid.test(databaseGuid) ||
      !/^(?:[a-f\d]{2}){1,85}$/i.test(login)
    )
      throw new Error(unsupported);
    return {
      version,
      server,
      pid,
      databaseGuid,
      login,
      backup: backup === '1',
      key: databaseKey(build, server, pid, databaseGuid, login)
    };
  }
  const sourceState = await readIdentity();
  await storage.verify();
  const { version, server, pid, databaseGuid, login } = sourceState;
  const serverMatches = `${instance}=${quote(server)} AND CONVERT(int,SERVERPROPERTY('ProcessID'))=${Number(pid)} AND SUSER_SID()=0x${login}`;
  const sourceMatches = `EXISTS(SELECT 1 FROM sys.database_recovery_status WHERE database_id=DB_ID(${quote(name)}) AND database_guid=${quote(databaseGuid)})`;
  const verifySource = async () => {
    const current = await readIdentity();
    if (current.key !== sourceState.key) throw new Error(identityChanged);
    return current;
  };
  const permissions =
    await master(`SET NOCOUNT ON; SELECT CASE WHEN HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','CREATE DATABASE')=1
    OR HAS_PERMS_BY_NAME(NULL,NULL,'CREATE ANY DATABASE')=1 OR HAS_PERMS_BY_NAME(NULL,NULL,'ALTER ANY DATABASE')=1 THEN 1 ELSE 0 END,
    CASE WHEN DB_ID(${quote(catalog ?? name)}) IS NULL THEN 1 ELSE 0 END, CASE WHEN ${chainingOff} THEN 1 ELSE 0 END,
    ${column('InstanceDefaultDataPath')}, ${column('InstanceDefaultLogPath')};`).catch(connectionProblem);
  const [create, absent, safe, fileProperty, logProperty] = permissions.split('\t');
  const files = recoveryDirectory(fileProperty);
  const logs = recoveryDirectory(logProperty);
  const canCreate = create === '1' && safe === '1' && Boolean(files && logs);
  const canRestore = Boolean(catalog && absent === '1' && canCreate);
  const identity = databaseKey(
    host,
    port,
    name,
    sourceState.key,
    objectStore,
    objectCA?.toString('base64'),
    catalog,
    files?.path,
    logs?.path
  );
  const option = quote(JSON.stringify({ s3: { region: objectStore.region } }));
  const restoreOptions = ', RESTORE_OPTIONS=' + option;
  const prepareCheck = async () => {
    if (!acceptTerms) throw new Error(terms);
    return verifier(command, signal);
  };
  let recoveredGuid;
  const recovered = (sql, options) =>
    query(
      catalog,
      `SET NOCOUNT ON;
    IF COALESCE(${sqlServerDatabaseGuid},'')<>${quote(recoveredGuid)} THROW 51000,'Catalog changed.',1; ${sql}`,
      options
    );
  return {
    engine: 'sqlserver',
    name: catalog ?? name,
    version,
    canRestore,
    identity,
    prepareCheck,
    check: async (data, prepared) => (prepared ?? (await prepareCheck()))(data, version),
    capabilities: { connect: true, backup: sourceState.backup, restore: canCreate },
    restoreHint:
      safe !== '1'
        ? 'Restore requires SQL Server cross-database ownership chaining to be disabled.'
        : catalog && absent !== '1'
          ? 'The selected SQL Server database name already exists.'
          : undefined,
    recovery: { host, port, dataDirectory: files?.path, logDirectory: logs?.path },
    endpoints: catalog ? [{ engine: 'sqlserver', host, port, name: catalog }] : undefined,
    async inventory() {
      if (recoveredGuid) return sqlServerInventory(recovered);
      await verifySource();
      return sqlServerInventory(source);
    },
    async export() {
      if (!(await verifySource()).backup)
        throw new Error('The remote account does not have verified backup permissions.');
      const file = storage.file('backup');
      try {
        await source(
          `SET NOCOUNT ON; IF NOT (${serverMatches} AND ${sourceMatches}) THROW 51000,'Catalog changed.',1;
          IF EXISTS (SELECT 1 FROM sys.databases WHERE database_id=DB_ID() AND (is_encrypted=1 OR state<>0))
            OR EXISTS(SELECT 1 FROM sys.database_files WHERE type NOT IN (0,1)) OR (SELECT COUNT(*) FROM sys.database_files)<>2
            OR (SELECT SUM(CONVERT(bigint,size))*8192 FROM sys.database_files)>${sqlServerAllocationLimit}
            THROW 51001,'Unsupported database file layout.',1;
          BACKUP DATABASE ${ident(name)} TO URL=${quote(file.url)} WITH COPY_ONLY, CHECKSUM, COMPRESSION, FORMAT, BACKUP_OPTIONS=${option};`,
          { timeout: 120000 }
        );
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        if (error.issue === 'layout')
          throw new Error(
            'SQL Server recovery supports one data file and one log file, up to 1 GiB combined, without database encryption.'
          );
        throw new Error(noAccess);
      }
      return withCleanup(file, async () => {
        const data = await file.read(backupLimit - sqlServerBackupSignature.length);
        await verifySource();
        return { data: Buffer.concat([sqlServerBackupSignature, data]) };
      });
    },
    async restore(data, verifyShared) {
      if (!acceptTerms) throw new Error(terms);
      if (!canRestore) throw new Error(fresh);
      await verifySource();
      const native = data.subarray(sqlServerBackupSignature.length);
      const file = storage.file('restore');
      await file.upload(native);
      return withCleanup(file, async () => {
        const layout = await sqlServerBackupFiles(master, file.url, { url: true, options: restoreOptions });
        await master(`RESTORE VERIFYONLY FROM URL=${quote(file.url)} WITH FILE=1, CHECKSUM${restoreOptions};`, {
          timeout: 120000
        });
        await verifyShared();
        await verifySource();
        if (!(await file.read(backupLimit)).equals(native)) throw new Error(identityChanged);
        throwIfCancelled(signal);
        const token = 'stackforge-' + randomUUID();
        const restore = sqlServerRestoreSql(
          catalog,
          file.url,
          layout,
          files.join(files.path, token + '.mdf'),
          logs.join(logs.path, token + '.ldf'),
          ', RESTRICTED_USER' + restoreOptions,
          true
        );
        const result = await master(
          `SET NOCOUNT ON;
          IF NOT (${serverMatches} AND ${sourceMatches} AND ${chainingOff}) OR DB_ID(${quote(catalog)}) IS NOT NULL
          OR COALESCE(${column('InstanceDefaultDataPath')},'')<>${quote(fileProperty)} OR COALESCE(${column('InstanceDefaultLogPath')},'')<>${quote(logProperty)}
          THROW 51000,'Catalog or destination changed.',1;
          ${restore}
          IF NOT EXISTS(SELECT 1 FROM sys.databases WHERE database_id=DB_ID(${quote(catalog)}) AND ${restricted}) THROW 51000,'Unsafe catalog options.',1;
          SELECT database_guid FROM sys.database_recovery_status WHERE database_id=DB_ID(${quote(catalog)});`,
          { timeout: 120000 }
        );
        recoveredGuid = result.split(/\r?\n/).at(-1);
        if (
          !guid.test(recoveredGuid) ||
          recoveredGuid === databaseGuid ||
          !(await file.read(backupLimit)).equals(native)
        )
          throw new Error(identityChanged);
        await recovered(`DBCC CHECKDB (${ident(catalog)}) WITH NO_INFOMSGS, ALL_ERRORMSGS;`, { timeout: 120000 });
      });
    },
    async finishRestore() {
      await master(`SET NOCOUNT ON; IF NOT (${serverMatches} AND ${chainingOff}) OR NOT EXISTS(SELECT 1 FROM sys.database_recovery_status AS r
        JOIN sys.databases AS d ON r.database_id=d.database_id WHERE r.database_id=DB_ID(${quote(catalog)}) AND database_guid=${quote(recoveredGuid)} AND ${restricted})
        THROW 51000,'Catalog changed.',1; ALTER DATABASE ${ident(catalog)} SET MULTI_USER WITH NO_WAIT;`);
    }
  };
}
