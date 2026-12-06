import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, rename, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { inspectArchive } from '../../src/database/backup/archive.mjs';
import { nativeSqlServerVerifier } from '../../src/database/backup/native-sql-server.mjs';
import { sqlServerBackupSignature } from '../../src/database/backup/payload.mjs';
import {
  sqlServerBackupFiles,
  sqlServerInventory,
  sqlServerRestoreSql
} from '../../src/database/backup/sql-server-transfer.mjs';
import { createApp } from '../../src/http/server.mjs';
import { run } from '../../src/platform/process.mjs';

if (process.argv[2] === '--docker') {
  const file = await readFile(process.argv[3]);
  const { data, metadata } = inspectArchive(file, 'sqlserver', '16.0.99999');
  const actual = await (await nativeSqlServerVerifier(run))(data, metadata.version);
  const expected = JSON.parse(await readFile(process.argv[4], 'utf8'));
  assert.deepEqual(actual, expected);
  console.log('Verified the Windows backup with the production Linux Docker verifier.');
  process.exit(0);
}

assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.platform, 'win32');
const nonce = randomBytes(5).toString('hex');
const root = 'C:\\StackForge-recovery-' + nonce;
const port = 15423;
const host = '127.0.0.1';
const source = 'sf_native_source';
const destination = 'sf_native_recovered';
const backupLogin = 'sf_backup_operator';
const password = 'Sf1!' + randomBytes(16).toString('hex');
console.log('::add-mask::' + password);
const query = (sql, { catalog = 'master', serverPort = port } = {}) =>
  run(
    'sqlcmd',
    [
      '-S',
      `tcp:${host},${serverPort}`,
      '-d',
      catalog,
      '-E',
      '-C',
      '-l',
      '5',
      '-b',
      '-W',
      '-h',
      '-1',
      '-x',
      '-Q',
      sql
    ],
    { stdoutOnly: true, timeout: 120000 }
  );
const quote = value => "N'" + value.replaceAll("'", "''") + "'";
const folder = join(root, 'private backup');
const denied = join(root, 'no SQL service access');
const publicFolder = join(root, 'inherited');
const verifierFolder = join(root, 'isolated');
let app, expectedInventory;
try {
  await mkdir(root);
  const account = (await run('whoami', [], { stdoutOnly: true })).trim();
  async function protect(path, ...grants) {
    await run('icacls', [
      path,
      '/inheritance:r',
      '/grant:r',
      `${account}:(OI)(CI)F`,
      '*S-1-5-18:(OI)(CI)F',
      '*S-1-5-32-544:(OI)(CI)F',
      ...grants
    ]);
  }
  await protect(root, 'NT SERVICE\\MSSQL$SFNATIVE:RX', 'NT SERVICE\\MSSQL$SFVERIFY:RX');
  for (const [path, service] of [[folder, 'SFNATIVE'], [denied], [verifierFolder, 'SFVERIFY'], [publicFolder]]) {
    await mkdir(path);
    if (path !== publicFolder) await protect(path, ...(service ? [`NT SERVICE\\MSSQL$${service}:(OI)(CI)M`] : []));
  }
  for (const serverPort of [port, 15424]) {
    for (let attempt = 0; ; attempt++) {
      try {
        assert.match(
          await query("SET NOCOUNT ON; SELECT SERVERPROPERTY('Edition');", { serverPort }),
          /Developer Edition/i
        );
        break;
      } catch (error) {
        if (attempt === 30 || error.name === 'AssertionError') throw error;
        await delay(1000);
      }
    }
  }
  await query(`CREATE DATABASE [${source}]; CREATE LOGIN [${backupLogin}] WITH PASSWORD=${quote(password)};`);
  await query(
    `CREATE TABLE dbo.Orders (id int PRIMARY KEY, quantity int NOT NULL);
    INSERT dbo.Orders VALUES (100,42); CREATE USER [${backupLogin}] FOR LOGIN [${backupLogin}];
    ALTER ROLE db_backupoperator ADD MEMBER [${backupLogin}]; GRANT VIEW DEFINITION TO [${backupLogin}];`,
    { catalog: source }
  );
  await query('CREATE PROCEDURE dbo.ReadOrder AS SELECT quantity FROM dbo.Orders WHERE id=100;', {
    catalog: source
  });
  const nativeSqlServerVerify = async () => async data => {
    const id = 'sf_check_' + randomBytes(6).toString('hex');
    const path = join(verifierFolder, id + '.bak');
    const master = (sql, options) => query(sql, { ...options, serverPort: 15424 });
    assert.ok(data.subarray(0, sqlServerBackupSignature.length).equals(sqlServerBackupSignature));
    try {
      await writeFile(path, data.subarray(sqlServerBackupSignature.length), { flag: 'wx' });
      const files = await sqlServerBackupFiles(master, path);
      await master(
        sqlServerRestoreSql(id, path, files, join(verifierFolder, id + '.mdf'), join(verifierFolder, id + '.ldf'))
      );
      const db = sql => query(sql, { catalog: id, serverPort: 15424 });
      await db(`DBCC CHECKDB ([${id}]) WITH NO_INFOMSGS, ALL_ERRORMSGS;`);
      assert.equal((await db('SET NOCOUNT ON; EXEC dbo.ReadOrder;')).trim(), '42');
      expectedInventory = await sqlServerInventory(db);
      return expectedInventory;
    } finally {
      await master(`IF DB_ID('${id}') IS NOT NULL DROP DATABASE [${id}];`);
      await unlink(path);
    }
  };
  const command = (program, args, options) => {
    assert.ok(!args.some(arg => arg.includes(password)));
    return run(program, args, options)
      .then(async output => {
        if (
          process.env.SF_SQL_DEBUG === '1' &&
          program === 'powershell.exe' &&
          /^(ACL\||PARENT)/.test(output.trim())
        ) {
          console.error(output.trim());
        }
        return output;
      })
      .catch(error => {
        if (process.env.SF_SQL_DEBUG === '1')
          console.error(program, error.message.replaceAll(password, '[redacted]'));
        throw error;
      });
  };
  app = createApp({
    stateDir: join(root, 'state', 'jobs'),
    databaseAdapters: { command, nativeSqlServerVerify }
  }).listen(0, host);
  await once(app, 'listening');
  const base = `http://${host}:${app.address().port}`;
  const { token } = await (await fetch(base + '/api/state')).json();
  async function api(path, data, status = 200) {
    const response = await fetch(
      base + '/api/projects/' + path,
      data
        ? {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-StackForge-Token': token
            },
            body: JSON.stringify(data)
          }
        : undefined
    );
    const body = await response.text();
    assert.equal(body.includes(password), false);
    assert.equal(response.status, status, body);
    return JSON.parse(body);
  }
  async function add(name, credentials) {
    const project = join(root, name);
    await mkdir(project);
    await writeFile(
      join(project, 'appsettings.json'),
      JSON.stringify({
        ConnectionStrings: {
          Application: `Server=tcp:${host},${port};Database=${source};${credentials};TrustServerCertificate=True;`
        }
      })
    );
    const { id } = await api('import', { path: project }, 201);
    const { bindings } = await api(`${id}/database-discovery`);
    const binding = bindings.find(
      item => item.instance.engine === 'sqlserver' && item.instance.provider === 'local'
    );
    assert.ok(binding);
    return { id, bindingId: binding.id };
  }
  const integrated = await add('integrated', 'Integrated Security=True');
  const operator = await add('operator', `User Id=${backupLogin};Password=${password}`);
  for (const [target, canRestore] of [
    [integrated, true],
    [operator, false]
  ]) {
    const status = await api(`${target.id}/database-local-status`, {
      bindingId: target.bindingId,
      directory: folder
    });
    assert.deepEqual(status.capabilities, { connect: true, backup: true, restore: canRestore });
  }
  assert.match(
    (
      await api(
        `${integrated.id}/database-local-status`,
        { bindingId: integrated.bindingId, directory: publicFolder },
        409
      )
    ).error,
    /Restrict the backup folder/
  );
  const junction = join(root, 'junction');
  await symlink(folder, junction, 'junction');
  assert.match(
    (
      await api(
        `${integrated.id}/database-local-status`,
        { bindingId: integrated.bindingId, directory: junction },
        409
      )
    ).error,
    /existing private folder/
  );

  async function archive(
    target,
    {
      action,
      data,
      directory = folder,
      name = destination,
      approval,
      confirmed = name,
      terms = true,
      expected = 200
    } = {}
  ) {
    const response = await fetch(
      `${base}/api/projects/${target.id}/database-archive${action ? '/' + action : ''}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': data ? 'application/octet-stream' : 'application/json',
          'X-StackForge-Token': token,
          'X-StackForge-Binding': target.bindingId,
          'X-StackForge-Recovery-Directory': Buffer.from(directory).toString('base64'),
          'X-StackForge-Recovery-Catalog': name,
          ...(terms && { 'X-StackForge-SQL-Server-Terms': 'accepted' }),
          ...(approval && {
            'X-StackForge-Preview': approval,
            'X-StackForge-Target': Buffer.from(confirmed).toString('base64')
          })
        },
        body: data ?? '{}'
      }
    );
    if (!action && response.ok && expected === 200) return Buffer.from(await response.arrayBuffer());
    const body = await response.text();
    assert.equal(body.includes(password), false);
    assert.equal(response.status, expected, body);
    return JSON.parse(body);
  }
  assert.match((await archive(operator, { terms: false, expected: 409 })).error, /SQL Server Developer terms/);
  assert.match((await archive(operator, { directory: denied, expected: 409 })).error, /Windows service SID/);
  const backup = await archive(operator);
  await query('UPDATE dbo.Orders SET quantity=84;', { catalog: source });
  assert.match(
    (await archive(operator, { action: 'preview', data: backup, expected: 409 })).error,
    /CREATE DATABASE/
  );
  assert.match(
    (await archive(integrated, { action: 'preview', data: backup, name: source.toUpperCase(), expected: 409 }))
      .error,
    /different from the source/
  );
  const corrupt = Buffer.from(backup);
  corrupt[corrupt.length - 1] ^= 1;
  assert.match((await archive(integrated, { action: 'preview', data: corrupt, expected: 409 })).error, /checksum/);
  const preview = await archive(integrated, { action: 'preview', data: backup });
  assert.equal(preview.name, destination);
  assert.equal(preview.recovery.port, port);
  await archive(integrated, {
    action: 'restore',
    data: backup,
    approval: preview.id,
    confirmed: source,
    expected: 409
  });
  const originalFolder = folder + '-original';
  await rename(folder, originalFolder);
  await mkdir(folder);
  await protect(folder, 'NT SERVICE\\MSSQL$SFNATIVE:(OI)(CI)M');
  await archive(integrated, { action: 'restore', data: backup, approval: preview.id, expected: 409 });
  await rmdir(folder);
  await rename(originalFolder, folder);
  await query(`CREATE DATABASE [${destination}];`);
  await query('CREATE TABLE dbo.KeepMe (id int);', { catalog: destination });
  await archive(integrated, { action: 'restore', data: backup, approval: preview.id, expected: 409 });
  assert.equal(
    (
      await query("SET NOCOUNT ON; SELECT COUNT(*) FROM sys.tables WHERE name='KeepMe';", { catalog: destination })
    ).trim(),
    '1'
  );
  await query(`DROP DATABASE [${destination}];`);
  const approved = await archive(integrated, { action: 'preview', data: backup });
  await archive(integrated, { action: 'restore', data: backup, approval: approved.id });
  assert.equal((await query('SET NOCOUNT ON; EXEC dbo.ReadOrder;', { catalog: destination })).trim(), '42');
  assert.equal((await query('SET NOCOUNT ON; EXEC dbo.ReadOrder;', { catalog: source })).trim(), '84');
  await archive(integrated, { action: 'restore', data: backup, approval: approved.id, expected: 409 });
  assert.deepEqual(await readdir(folder), []);
  assert.deepEqual(await readdir(denied), []);
  const output = process.argv[2];
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'windows-fixture.sfdb'), backup);
  await writeFile(join(output, 'inventory.json'), JSON.stringify(expectedInventory));
  console.log(
    'Verified the native Windows archive API, isolated restore, permission failures and fresh-catalog guards.'
  );
} finally {
  if (app) await new Promise(resolve => app.close(resolve));
  await query(`IF DB_ID('${destination}') IS NOT NULL DROP DATABASE [${destination}];
    IF DB_ID('${source}') IS NOT NULL DROP DATABASE [${source}];
    IF SUSER_ID('${backupLogin}') IS NOT NULL DROP LOGIN [${backupLogin}];`).catch(() => {});
  await rm(root, { recursive: true, force: true });
}
