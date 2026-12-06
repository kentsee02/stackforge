import { randomBytes } from 'node:crypto';
import { win32 as windows } from 'node:path';
import { run, throwIfCancelled } from '../../platform/process.mjs';
import { databaseKey, databaseName } from '../discovery.mjs';
import { localSqlServerConnection } from '../adapters/local-status.mjs';
import { queryLocalSqlServer } from '../adapters/sql-server-session.mjs';
import { dockerSession } from '../docker/development-database.mjs';
import { sqlServerDatabaseGuid } from '../docker/sql-server-development.mjs';
import { backupLimit } from './docker-transfer.mjs';
import { sqlServerBackupSignature } from './payload.mjs';
import {
  sqlServerAllocationLimit,
  sqlServerBackupFiles,
  sqlServerInventory,
  sqlServerRestoreSql,
  verifySqlServerBackup
} from './sql-server-transfer.mjs';
import { windowsSqlServerPath, windowsSqlServerStorage } from './windows-sql-server-storage.mjs';

const unsupported = 'Native SQL Server recovery requires a direct Windows SQL Server 2022 connection.';
const changed = 'The SQL Server service, source catalog, or recovery destination changed.';
const fresh = 'Enter a new SQL Server database name that is different from the source.';
const blocked =
  'SQL Server could not access the backup file. Check the backup folder permissions for its Windows service SID.';
const permission = 'The SQL login lacks the database permissions needed for this recovery operation.';
const layout =
  'SQL Server recovery supports one data file and one log file, up to 1 GiB combined, without database encryption.';
const terms = 'Accept the SQL Server Developer terms for the isolated Docker verification instance.';
const chainingOff =
  "EXISTS(SELECT 1 FROM sys.configurations WHERE name='cross db ownership chaining' AND CONVERT(int,value_in_use)=0)";
const safeCatalog = 'is_trustworthy_on=0 AND is_db_chaining_on=0 AND user_access=2';
const chainingHint = 'Restore requires SQL Server cross-database ownership chaining to be disabled.';
const guid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const quote = value => "N'" + value.replaceAll("'", "''") + "'";
const ident = value => '[' + value.replaceAll(']', ']]') + ']';
const versionPattern = /^(16\.\d+\.\d+)(?:\.\d+)?$/;
const imageName = 'mcr.microsoft.com/mssql/server:2022-latest';
const pathProperty = name =>
  `CONVERT(varchar(1024),CONVERT(varbinary(512),CONVERT(nvarchar(256),SERVERPROPERTY('${name}'))),2)`;

export async function nativeSqlServerVerifier(command, signal) {
  const { cli } = await dockerSession(command, signal);
  let inspection;
  try {
    inspection = JSON.parse(
      await cli(['image', 'inspect', '--format', '[{{json .Id}},{{json .RepoDigests}}]', imageName])
    );
  } catch (error) {
    if (error.name === 'AbortError') throw error;
  }
  const [id, digests] = inspection ?? [];
  if (
    !/^sha256:[a-f\d]{64}$/.test(id) ||
    !digests?.some(digest => /^mcr\.microsoft\.com\/mssql\/server@sha256:[a-f\d]{64}$/.test(digest))
  ) {
    throw new Error('Pull the official SQL Server 2022 Docker image before verifying a backup.');
  }
  return (data, version) => verifySqlServerBackup(cli, id, data, signal, version);
}

export async function nativeSqlServerArchive({
  project,
  binding,
  options,
  command = run,
  signal,
  verifier = nativeSqlServerVerifier
}) {
  if (process.platform !== 'win32') throw new Error(unsupported);
  const { host, port, name, auth } = await localSqlServerConnection(project, binding);
  if (/^(master|model|msdb|tempdb)$/i.test(name)) throw new Error(unsupported);
  const query = (database, sql, opts) =>
    queryLocalSqlServer({ host, port, name: database }, auth, sql, {
      command,
      signal,
      disableScripting: true,
      ...opts
    });
  const source = (sql, opts) => query(name, sql, opts);
  const master = (sql, opts) => query('master', sql, opts);
  async function state() {
    const result =
      await source(`SET NOCOUNT ON; SELECT CONVERT(varchar(40),SERVERPROPERTY('ProductVersion')), DB_NAME(),
      CONVERT(int,SERVERPROPERTY('ProcessID')), CONVERT(int,CONNECTIONPROPERTY('local_tcp_port')),
      CONVERT(varchar(45),CONNECTIONPROPERTY('local_net_address')), ${sqlServerDatabaseGuid},
      COALESCE('MSSQL$'+CONVERT(varchar(128),SERVERPROPERTY('InstanceName')),'MSSQLSERVER'),
      CONVERT(varchar(170),SUSER_SID(),2),
      CASE WHEN HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','BACKUP DATABASE')=1
        AND HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','VIEW DEFINITION')=1 THEN 1 ELSE 0 END;`);
    const [product, catalog, pid, serverPort, serverAddress, key, serviceName, principal, canBackup] =
      result.split('\t');
    const version = versionPattern.exec(product)?.[1];
    if (
      !version ||
      catalog !== name ||
      !/^\d{1,10}$/.test(pid) ||
      Number(serverPort) !== port ||
      serverAddress !== host ||
      !guid.test(key) ||
      !/^MSSQL(?:SERVER|\$[a-z\d_]{1,16})$/i.test(serviceName) ||
      !/^(?:[a-f\d]{2}){1,85}$/i.test(principal)
    )
      throw new Error(unsupported);
    return { version, pid, key, serviceName, principal, canBackup: canBackup === '1' };
  }
  const initial = await state();
  const storage = await windowsSqlServerStorage({
    directory: options.directory,
    host,
    port,
    pid: initial.pid,
    serviceName: initial.serviceName,
    command,
    signal
  });
  const serverMatches = `CONVERT(int,SERVERPROPERTY('ProcessID'))=${Number(initial.pid)} AND CONVERT(int,CONNECTIONPROPERTY('local_tcp_port'))=${port}
    AND CONVERT(varchar(45),CONNECTIONPROPERTY('local_net_address'))=${quote(host)}
    AND SUSER_SID()=0x${initial.principal}`;
  const sourceMatches = `EXISTS(SELECT 1 FROM sys.database_recovery_status WHERE database_id=DB_ID(${quote(name)}) AND database_guid=${quote(initial.key)})`;
  async function verifySource() {
    const current = await state();
    if (
      current.version !== initial.version ||
      current.pid !== initial.pid ||
      current.key !== initial.key ||
      current.principal !== initial.principal ||
      current.serviceName !== initial.serviceName
    )
      throw new Error(changed);
    await storage.verify();
    return current;
  }
  const destination = options.catalog;
  if (
    destination &&
    (!databaseName.test(destination) ||
      /^(master|model|msdb|tempdb)$/i.test(destination) ||
      destination.toLowerCase() === name.toLowerCase())
  )
    throw new Error(fresh);
  async function restoreState() {
    const result =
      await master(`SET NOCOUNT ON; SELECT CASE WHEN HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','CREATE DATABASE')=1
      OR HAS_PERMS_BY_NAME(NULL,NULL,'CREATE ANY DATABASE')=1 OR HAS_PERMS_BY_NAME(NULL,NULL,'ALTER ANY DATABASE')=1 THEN 1 ELSE 0 END,
      CASE WHEN DB_ID(${quote(destination ?? name)}) IS NULL THEN 1 ELSE 0 END,
      CASE WHEN ${chainingOff} THEN 1 ELSE 0 END,
      ${pathProperty('InstanceDefaultDataPath')}, ${pathProperty('InstanceDefaultLogPath')};`);
    const [allowed, missing, chainingDisabled, files, logs] = result.split('\t');
    const directory = hex =>
      /^[a-f\d]+$/i.test(hex) ? windowsSqlServerPath(Buffer.from(hex, 'hex').toString('utf16le')) : undefined;
    return {
      allowed: allowed === '1',
      missing: missing === '1',
      chainingDisabled: chainingDisabled === '1',
      files: directory(files),
      logs: directory(logs),
      fileProperty: files,
      logProperty: logs
    };
  }
  const restore = await restoreState();
  const canCreate = restore.allowed && restore.chainingDisabled && Boolean(restore.files && restore.logs);
  const canRestore = Boolean(destination && canCreate && restore.missing);
  const identity = databaseKey(
    host,
    port,
    name,
    initial.version,
    initial.pid,
    initial.key,
    initial.principal,
    ...storage.identity,
    destination,
    restore.files,
    restore.logs
  );
  const prepareCheck = async () => {
    if (!options.acceptTerms) throw new Error(terms);
    return verifier(command, signal);
  };
  let restoredGuid;
  const recovered = (sql, opts) => query(destination, sql, opts);
  async function recoveryQuery(sql, opts) {
    const output = await recovered(
      `SET NOCOUNT ON; IF COALESCE(${sqlServerDatabaseGuid},'')<>${quote(restoredGuid)} THROW 51000,'Catalog changed.',1; ${sql}`,
      opts
    );
    return output;
  }

  return {
    engine: 'sqlserver',
    name: destination ?? name,
    version: initial.version,
    identity,
    canRestore,
    prepareCheck,
    async check(data, verify = undefined) {
      return (verify ?? (await prepareCheck()))(data, initial.version);
    },
    recovery: { host, port, dataDirectory: restore.files, logDirectory: restore.logs },
    endpoints: destination ? [{ engine: 'sqlserver', host, port, name: destination }] : undefined,
    capabilities: { connect: true, backup: initial.canBackup, restore: canCreate },
    restoreHint: !restore.chainingDisabled
      ? chainingHint
      : destination && !restore.missing
        ? 'The selected SQL Server database name already exists.'
        : undefined,
    async inventory() {
      if (restoredGuid) return sqlServerInventory(recoveryQuery);
      await verifySource();
      return sqlServerInventory(source);
    },
    async export() {
      if (!options.acceptTerms) throw new Error(terms);
      const current = await verifySource();
      if (!current.canBackup) throw new Error(permission);
      return storage.use(undefined, async (path, read) => {
        try {
          await source(
            `SET NOCOUNT ON; IF NOT (${serverMatches} AND ${sourceMatches}) THROW 51000,'Catalog changed.',1;
            IF EXISTS (SELECT 1 FROM sys.databases WHERE database_id=DB_ID() AND (is_encrypted=1 OR state<>0))
              OR EXISTS (SELECT 1 FROM sys.database_files WHERE type NOT IN (0,1))
              OR (SELECT COUNT(*) FROM sys.database_files)<>2
              OR (SELECT SUM(CONVERT(bigint,size))*8192 FROM sys.database_files)>${sqlServerAllocationLimit}
              THROW 51001,'Unsupported database file layout.',1;
            BACKUP DATABASE ${ident(name)} TO DISK=${quote(path)} WITH COPY_ONLY, CHECKSUM, COMPRESSION, FORMAT;`,
            { timeout: 120000 }
          );
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          if (error.issue === 'storage') throw new Error(blocked);
          if (error.issue === 'permission') throw new Error(permission);
          if (error.issue === 'layout') throw new Error(layout);
          throw new Error(
            'Could not create the native SQL Server backup. Check the catalog and available disk space.'
          );
        }
        await verifySource();
        const native = await read(backupLimit - sqlServerBackupSignature.length);
        return { data: Buffer.concat([sqlServerBackupSignature, native]) };
      });
    },
    async restore(data, verifyShared) {
      if (!options.acceptTerms) throw new Error(terms);
      if (!canRestore) throw new Error(fresh);
      await verifySource();
      const native = data.subarray(sqlServerBackupSignature.length);
      return storage.use(native, async (path, read) => {
        try {
          const files = await sqlServerBackupFiles(master, path);
          await master(`RESTORE VERIFYONLY FROM DISK=${quote(path)} WITH FILE=1, CHECKSUM;`, { timeout: 120000 });
          const token = `stackforge-${randomBytes(16).toString('hex')}`;
          const dataPath = windows.join(restore.files, token + '.mdf');
          const logPath = windows.join(restore.logs, token + '.ldf');
          await verifySource();
          await verifyShared();
          if (!(await read(backupLimit)).equals(native)) throw new Error(changed);
          throwIfCancelled(signal);
          const result = await master(
            `SET NOCOUNT ON;
            IF NOT (${serverMatches} AND ${sourceMatches} AND ${chainingOff}) OR DB_ID(${quote(destination)}) IS NOT NULL
              OR COALESCE(${pathProperty('InstanceDefaultDataPath')},'')<>${quote(restore.fileProperty)}
              OR COALESCE(${pathProperty('InstanceDefaultLogPath')},'')<>${quote(restore.logProperty)}
              THROW 51000,'Catalog or destination changed.',1;
            ${sqlServerRestoreSql(destination, path, files, dataPath, logPath, ', RESTRICTED_USER')}
            IF NOT EXISTS(SELECT 1 FROM sys.databases WHERE database_id=DB_ID(${quote(destination)}) AND ${safeCatalog})
              THROW 51000,'Unsafe catalog options.',1;
            SELECT database_guid FROM sys.database_recovery_status WHERE database_id=DB_ID(${quote(destination)});`,
            { timeout: 120000 }
          );
          restoredGuid = result.split(/\r?\n/).at(-1);
          if (!guid.test(restoredGuid) || restoredGuid === initial.key) throw new Error(changed);
          await recoveryQuery(`DBCC CHECKDB (${ident(destination)}) WITH NO_INFOMSGS, ALL_ERRORMSGS;`, {
            timeout: 120000
          });
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          if (error.issue === 'storage') throw new Error(blocked);
          if (error.issue === 'permission') throw new Error(permission);
          throw new Error(
            'SQL Server could not finish the restore. Check the new catalog and service permissions before retrying.'
          );
        }
      });
    },
    async finishRestore() {
      await master(`SET NOCOUNT ON; IF NOT (${serverMatches} AND ${chainingOff}) OR NOT EXISTS(
        SELECT 1 FROM sys.database_recovery_status AS r JOIN sys.databases AS d ON r.database_id=d.database_id
        WHERE r.database_id=DB_ID(${quote(destination)}) AND database_guid=${quote(restoredGuid)} AND ${safeCatalog}) THROW 51000,'Catalog changed.',1;
        ALTER DATABASE ${ident(destination)} SET MULTI_USER WITH NO_WAIT;`);
    }
  };
}
