import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { throwIfCancelled } from '../../platform/process.mjs';
import {
  sqlServerContainerQuery,
  sqlServerDatabaseGuid,
  sqlServerDevelopment
} from '../docker/sql-server-development.mjs';
import { backupLimit } from './docker-transfer.mjs';
import { sqlServerBackupSignature } from './payload.mjs';

const label = 'io.stackforge.sqlserver-restore-check';
const invalidBackup =
  'SQL Server backup verification requires a checksummed full backup with one data file and one log file.';
const changed = 'Could not verify the project SQL Server database.';
export const sqlServerAllocationLimit = 1024 * 1024 * 1024;
const guid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const containerId = /^[a-f\d]{64}$/;
const dataDirectory = '/var/opt/mssql/data/';
const quote = value => "N'" + value.replaceAll("'", "''") + "'";
const ident = value => '[' + value.replaceAll(']', ']]') + ']';

const objects = db => `SELECT o.type, QUOTENAME(s.name) AS schema_name, QUOTENAME(o.name) AS object_name
  FROM ${db}sys.objects AS o INNER JOIN ${db}sys.schemas AS s ON o.schema_id=s.schema_id WHERE o.is_ms_shipped=0`;
const empty = db => `NOT EXISTS (${objects(db)}) AND
  NOT EXISTS (SELECT 1 FROM ${db}sys.schemas WHERE schema_id BETWEEN 5 AND 16383) AND
  NOT EXISTS (SELECT 1 FROM ${db}sys.database_principals WHERE principal_id>4 AND is_fixed_role=0 AND name<>N'public') AND
  NOT EXISTS (SELECT 1 FROM ${db}sys.triggers WHERE parent_class=0 AND is_ms_shipped=0) AND
  NOT EXISTS (SELECT 1 FROM ${db}sys.types WHERE is_user_defined=1) AND
  NOT EXISTS (SELECT 1 FROM ${db}sys.assemblies WHERE is_user_defined=1) AND
  NOT EXISTS (SELECT 1 FROM ${db}sys.partition_functions) AND
  NOT EXISTS (SELECT 1 FROM ${db}sys.fulltext_catalogs) AND
  NOT EXISTS (SELECT 1 FROM ${db}sys.database_scoped_credentials) AND
  NOT EXISTS (SELECT 1 FROM ${db}sys.extended_properties WHERE class<>0 OR name<>N'StackForgeOwner')`;
const ownership = record => `EXISTS (SELECT 1 FROM master.sys.database_recovery_status
  WHERE database_id=DB_ID(${quote(record.name)}) AND database_guid=${quote(record.sqlDatabase)}) AND
  EXISTS (SELECT 1 FROM ${ident(record.name)}.sys.extended_properties
  WHERE class=0 AND name=N'StackForgeOwner' AND CONVERT(nvarchar(32),value)=${quote(record.key)})`;
const writable = name => `EXISTS (SELECT 1 FROM sys.databases WHERE database_id=DB_ID(${quote(name)})
  AND state=0 AND user_access=0 AND is_read_only=0 AND is_auto_update_stats_async_on=0)`;
const idle = name => `NOT EXISTS (SELECT 1 FROM sys.dm_exec_sessions WHERE database_id=DB_ID(${quote(name)})
  AND is_user_process=1 AND session_id<>@@SPID)`;

export async function sqlServerInventory(query) {
  const output = (
    await query(`SET NOCOUNT ON;
    DECLARE @inventory nvarchar(max)=(
      SELECT type, schema_name, object_name FROM (${objects('')}) AS items
      ORDER BY type COLLATE Latin1_General_100_BIN2, schema_name COLLATE Latin1_General_100_BIN2, object_name COLLATE Latin1_General_100_BIN2
      FOR JSON PATH);
    SELECT CONVERT(varchar(15),COUNT_BIG(*))+'|'+CONVERT(varchar(64),HASHBYTES('SHA2_256',COALESCE(@inventory,N'[]')),2)
      FROM sys.objects WHERE is_ms_shipped=0;`)
  ).trim();
  const result = /^(\d{1,12})\|([a-f\d]{64})$/i.exec(output);
  if (!result) throw new Error(changed);
  return { count: Number(result[1]), objects: [result[2]], limited: false };
}

async function withBackupFile(cli, container, data, task) {
  const path = '/tmp/stackforge-' + randomBytes(16).toString('hex') + '.bak';
  try {
    if (data !== undefined) {
      if (
        !Buffer.isBuffer(data) ||
        data.length <= sqlServerBackupSignature.length ||
        !data.subarray(0, sqlServerBackupSignature.length).equals(sqlServerBackupSignature)
      )
        throw new Error(invalidBackup);
      await cli(['exec', '-i', container, 'sh', '-c', 'umask 077; set -C; cat > "$1"', 'stackforge', path], {
        input: data.subarray(sqlServerBackupSignature.length),
        timeout: 90000
      });
    }
    return await task(path);
  } finally {
    await cli(['exec', container, 'rm', '-f', '--', path], { signal: null, timeout: 10000 }).catch(() => {});
  }
}

export async function sqlServerBackupFiles(query, path, { url = false, options = '' } = {}) {
  const output = await query(
    `SET NOCOUNT ON;
    DECLARE @files TABLE (LogicalName nvarchar(128), PhysicalName nvarchar(260), Type char(1), FileGroupName nvarchar(128),
      Size numeric(20,0), MaxSize numeric(20,0), FileId bigint, CreateLSN numeric(25,0), DropLSN numeric(25,0),
      UniqueId uniqueidentifier, ReadOnlyLSN numeric(25,0), ReadWriteLSN numeric(25,0), BackupSizeInBytes bigint,
      SourceBlockSize int, FileGroupId int, LogGroupGUID uniqueidentifier, DifferentialBaseLSN numeric(25,0),
      DifferentialBaseGUID uniqueidentifier, IsReadOnly bit, IsPresent bit, TDEThumbprint varbinary(32), SnapshotURL nvarchar(360));
    DECLARE @statement nvarchar(max)=${quote('RESTORE FILELISTONLY FROM ' + (url ? 'URL=' : 'DISK=') + quote(path) + ' WITH FILE=1' + options)};
    INSERT @files EXEC(@statement);
    IF (SELECT COUNT(*) FROM @files)<>2 OR (SELECT SUM(Size) FROM @files)>${sqlServerAllocationLimit}
      OR EXISTS(SELECT 1 FROM @files WHERE IsPresent<>1 OR TDEThumbprint IS NOT NULL OR SnapshotURL IS NOT NULL)
      THROW 51000,'Unsupported backup file layout.',1;
    SELECT CONVERT(nvarchar(140),Type+N'|'+LogicalName) FROM @files ORDER BY Type;`,
    { timeout: 30000 }
  );
  const rows = output.trim().split(/\r?\n/);
  const data = /^D\|([\w .-]{1,128})$/.exec(rows[0])?.[1];
  const log = /^L\|([\w .-]{1,128})$/.exec(rows[1])?.[1];
  if (rows.length !== 2 || !data || !log) throw new Error(invalidBackup);
  return { data, log };
}

export function sqlServerRestoreSql(name, path, files, data, log, options = '', url = false) {
  return `RESTORE DATABASE ${ident(name)} FROM ${url ? 'URL' : 'DISK'}=${quote(path)} WITH FILE=1, CHECKSUM, RECOVERY,
    MOVE ${quote(files.data)} TO ${quote(data)}, MOVE ${quote(files.log)} TO ${quote(log)}${options};`;
}

export async function verifySqlServerBackup(cli, image, backup, signal, minimumVersion) {
  const nonce = randomBytes(12).toString('hex');
  const name = 'stackforge-sql-restore-' + nonce;
  const database = 'stackforge_check';
  try {
    const container = (
      await cli(
        [
          'run',
          '-d',
          '--pull=never',
          '--network',
          'none',
          '--name',
          name,
          '--label',
          label + '=' + nonce,
          '--memory',
          '2g',
          '--pids-limit',
          '512',
          '--env',
          'ACCEPT_EULA=Y',
          '--env',
          'MSSQL_PID=Developer',
          '--env',
          'MSSQL_MEMORY_LIMIT_MB=1400',
          '--env',
          'MSSQL_SA_PASSWORD',
          image
        ],
        { extraEnv: { MSSQL_SA_PASSWORD: 'Aa1!' + randomBytes(24).toString('hex') }, timeout: 30000 }
      )
    ).trim();
    if (!containerId.test(container)) throw new Error(invalidBackup);
    const master = (sql, options) => sqlServerContainerQuery(cli, container, 'master', sql, options);
    const query = sql => sqlServerContainerQuery(cli, container, database, sql, { timeout: 120000 });
    const deadline = Date.now() + 90000;
    for (;;) {
      try {
        await master('SET NOCOUNT ON; SELECT 1;');
        break;
      } catch (error) {
        if (error.name === 'AbortError' || Date.now() >= deadline) throw error;
      }
      await delay(600, undefined, { signal });
    }
    return await withBackupFile(cli, container, backup, async path => {
      if (minimumVersion) {
        const eligible =
          await master(`SET NOCOUNT ON; SELECT CASE WHEN PARSENAME(CONVERT(varchar(40),SERVERPROPERTY('ProductVersion')),4)='16'
          AND CONVERT(int,PARSENAME(CONVERT(varchar(40),SERVERPROPERTY('ProductVersion')),2))>=${Number(minimumVersion.split('.')[2])} THEN 1 ELSE 0 END;`);
        if (eligible.trim() !== '1') throw new Error(invalidBackup);
      }
      const files = await sqlServerBackupFiles(master, path);
      await master(
        sqlServerRestoreSql(database, path, files, dataDirectory + nonce + '.mdf', dataDirectory + nonce + '.ldf'),
        { timeout: 120000 }
      );
      if (minimumVersion)
        await query(
          "IF EXISTS(SELECT 1 FROM sys.databases WHERE database_id=DB_ID() AND (is_trustworthy_on=1 OR is_db_chaining_on=1)) THROW 51000,'Unsafe catalog options.',1;"
        );
      await query(`DBCC CHECKDB (${ident(database)}) WITH NO_INFOMSGS, ALL_ERRORMSGS;`);
      return sqlServerInventory(query);
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('The SQL Server backup could not be restored and verified in isolation.');
  } finally {
    try {
      const [container, marker] = (
        await cli(['container', 'inspect', '--format', '{{.Id}} {{index .Config.Labels "' + label + '"}}', name], {
          signal: null,
          timeout: 10000
        })
      )
        .trim()
        .split(' ');
      if (containerId.test(container) && marker === nonce)
        await cli(['container', 'rm', '-fv', container], { signal: null, timeout: 30000 });
    } catch {
      /* Recheck ownership before cleaning up a partial start. */
    }
  }
}

export async function sqlServerRestoreAllowed(cli, container, record) {
  const result = await sqlServerContainerQuery(
    cli,
    container,
    'master',
    `SET NOCOUNT ON; SELECT CASE WHEN ${writable(record.name)} AND ${empty(ident(record.name) + '.')} THEN 1 ELSE 0 END;`
  );
  return result.trim() === '1';
}

export async function sqlServerArchiveTarget({
  cli,
  record,
  verify,
  identity,
  beginWrite,
  updateIdentity,
  signal
}) {
  if (!guid.test(record.sqlDatabase)) throw new Error(changed);
  const checked = await verify();
  const container = checked.container;
  const master = (sql, options) => sqlServerContainerQuery(cli, container, 'master', sql, options);
  const query = (sql, options) => sqlServerContainerQuery(cli, container, record.name, sql, options);
  const database = ident(record.name);
  const prefix = database + '.';
  const image = (await cli(['container', 'inspect', '--format', '{{.Image}}', container])).trim();
  const productVersion = (
    await master("SET NOCOUNT ON; SELECT CONVERT(varchar(40),SERVERPROPERTY('ProductVersion'));")
  ).trim();
  const version = /^(16\.\d+\.\d+)(?:\.\d+)?$/.exec(productVersion)?.[1];
  if (!/^sha256:[a-f\d]{64}$/.test(image) || !version) throw new Error(changed);
  const canRestore = await sqlServerRestoreAllowed(cli, container, record);
  return {
    engine: 'sqlserver',
    name: record.name,
    version,
    identity,
    canRestore,
    check: data => verifySqlServerBackup(cli, image, data, signal),
    async inventory() {
      await verify();
      return sqlServerInventory(query);
    },
    async export() {
      await verify();
      return withBackupFile(cli, container, undefined, async path => {
        try {
          await master(
            `SET NOCOUNT ON; IF NOT (${ownership(record)}) THROW 51000,'Database ownership changed.',1;
            IF EXISTS (SELECT 1 FROM sys.databases WHERE database_id=DB_ID(${quote(record.name)}) AND (is_encrypted=1 OR is_read_only=1))
              OR EXISTS (SELECT 1 FROM sys.master_files WHERE database_id=DB_ID(${quote(record.name)}) AND type NOT IN (0,1))
              OR (SELECT COUNT(*) FROM sys.master_files WHERE database_id=DB_ID(${quote(record.name)}))<>2
              OR (SELECT SUM(CONVERT(bigint,size))*8192 FROM sys.master_files WHERE database_id=DB_ID(${quote(record.name)}))>${sqlServerAllocationLimit}
              THROW 51000,'Unsupported database file layout or size.',1;
            BACKUP DATABASE ${database} TO DISK=${quote(path)} WITH COPY_ONLY, CHECKSUM, COMPRESSION, INIT;`,
            { timeout: 120000 }
          );
          const native = await cli(['exec', container, 'cat', '--', path], {
            binaryLimit: backupLimit - sqlServerBackupSignature.length,
            timeout: 90000
          });
          return { data: Buffer.concat([sqlServerBackupSignature, native]) };
        } catch (error) {
          if (error.name === 'AbortError' || error.code === 'OUTPUT_LIMIT') throw error;
          throw new Error(
            'Could not create the SQL Server backup. Check the project database and available disk space.'
          );
        }
      });
    },
    async restore(data, verifyShared) {
      await verify();
      return withBackupFile(cli, container, data, async path => {
        const files = await sqlServerBackupFiles(master, path);
        const output = (
          await master(`SET NOCOUNT ON; SELECT CONVERT(varchar(240),
          CASE type WHEN 0 THEN 'ROWS|' WHEN 1 THEN 'LOG|' ELSE 'OTHER|' END + CONVERT(varchar(220),physical_name) COLLATE DATABASE_DEFAULT)
          FROM sys.master_files WHERE database_id=DB_ID(${quote(record.name)}) ORDER BY type;`)
        ).trim();
        const [dataFile, logFile, ...other] = output.split(/\r?\n/);
        const dataPath = /^ROWS\|(\/var\/opt\/mssql\/data\/[\w.-]+\.mdf)$/.exec(dataFile)?.[1];
        const logPath = /^LOG\|(\/var\/opt\/mssql\/data\/[\w.-]+\.ldf)$/.exec(logFile)?.[1];
        if (!dataPath || !logPath || other.length) throw new Error(changed);
        await verifyShared?.();
        await verify();
        throwIfCancelled(signal);
        beginWrite();
        try {
          await master(
            `SET NOCOUNT ON; DECLARE @locked bit=0;
            BEGIN TRY
              IF NOT (${ownership(record)}) OR NOT (${writable(record.name)}) OR NOT (${empty(prefix)})
                THROW 51000,'Database target changed.',1;
              IF NOT (${idle(record.name)}) THROW 51000,'Database target has active connections.',1;
              ALTER DATABASE ${database} SET SINGLE_USER WITH NO_WAIT;
              SET @locked=1;
              IF NOT (${ownership(record)}) OR NOT (${empty(prefix)}) THROW 51000,'Database target changed.',1;
              IF NOT (${idle(record.name)}) THROW 51000,'Database target has active connections.',1;
              ${sqlServerRestoreSql(record.name, path, files, dataPath, logPath, ', REPLACE, RESTRICTED_USER')}
              ALTER DATABASE ${database} SET TRUSTWORTHY OFF;
              ALTER DATABASE ${database} SET DB_CHAINING OFF;
              IF EXISTS (SELECT 1 FROM ${prefix}sys.extended_properties WHERE class=0 AND name=N'StackForgeOwner')
                EXEC ${prefix}sys.sp_updateextendedproperty @name=N'StackForgeOwner', @value=${quote(record.key)};
              ELSE EXEC ${prefix}sys.sp_addextendedproperty @name=N'StackForgeOwner', @value=${quote(record.key)};
            END TRY
            BEGIN CATCH
              IF @locked=1 AND (${ownership(record)}) ALTER DATABASE ${database} SET MULTI_USER WITH NO_WAIT;
              THROW;
            END CATCH;`,
            { timeout: 120000 }
          );
          const sqlDatabase = await sqlServerDevelopment(cli, container, {
            ...record,
            sqlDatabase: undefined
          }).identity();
          await updateIdentity(sqlDatabase);
          await master(`ALTER DATABASE ${database} SET MULTI_USER WITH NO_WAIT;`);
          await verify();
        } catch {
          throw new Error(
            'SQL Server could not finish the restore. Check that the target is empty and has no active connections, then review its state.'
          );
        }
      });
    }
  };
}
