import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../../src/http/server.mjs';
import { run } from '../../src/platform/process.mjs';

assert.equal(process.env.GITHUB_ACTIONS, 'true');
const {
  SF_SQL_CONTAINER: container,
  SF_SQL_HOST: host,
  SF_OBJECT_ENDPOINT: endpoint,
  SF_OBJECT_CA: ca,
  MSSQL_SA_PASSWORD: password,
  SF_SQL_STORAGE_SECRET: engineKey,
  SF_APP_STORAGE_SECRET: appKey
} = process.env;
const root = await mkdtemp(join(tmpdir(), 'stackforge-remote-recovery-'));
const sqlcmd = '/opt/mssql-tools18/bin/sqlcmd';
const master = sql =>
  run(
    'docker',
    [
      'exec',
      '-i',
      '-e',
      'SQLCMDPASSWORD',
      container,
      sqlcmd,
      '-S',
      host,
      '-U',
      'sa',
      '-N',
      '-b',
      '-W',
      '-h',
      '-1'
    ],
    { env: { ...process.env, SQLCMDPASSWORD: password }, stdoutOnly: true, input: Buffer.from(sql + '\nGO\n') }
  );
const command = (program, args, options) => {
  if (program !== 'sqlcmd') return run(program, args, options);
  assert.ok(args.includes('-N') && !args.includes('-C'));
  assert.ok(!args.some(arg => arg.includes(password) || arg.includes(appKey) || arg.includes(engineKey)));
  return run('docker', ['exec', '-i', '-e', 'SQLCMDPASSWORD', container, sqlcmd, ...args], options).catch(
    error => {
      console.error(
        error.message
          .replaceAll(password, '[redacted]')
          .replaceAll(appKey, '[redacted]')
          .replaceAll(engineKey, '[redacted]')
      );
      throw error;
    }
  );
};
const known = new Map();
const vault = {
  async save(value) {
    const ref = crypto.randomUUID();
    known.set(ref, value);
    return ref;
  },
  async read(ref) {
    return known.get(ref);
  },
  async remove(ref) {
    known.delete(ref);
  }
};
const bucket = 'stackforge-acceptance';
const prefix = 'fixture';
const source = 'remote_source';
const target = 'recovered_fixture';
const storage = { endpoint, bucket, prefix, region: 'us-east-1', accessKey: 'appfixture', secretKey: appKey };
let app;
try {
  for (let attempt = 0; ; attempt++) {
    try {
      await master('SELECT 1;');
      break;
    } catch (error) {
      if (attempt === 60) throw error;
      await delay(1000);
    }
  }
  await master(`CREATE DATABASE [${source}];`);
  await master(
    `CREATE CREDENTIAL [${endpoint.replace('https:', 's3:')}/${bucket}/${prefix}] WITH IDENTITY='S3 Access Key', SECRET='enginefixture:${engineKey}';`
  );
  await master(
    `USE [${source}]; CREATE TABLE dbo.Orders (id int PRIMARY KEY, quantity int NOT NULL); INSERT dbo.Orders VALUES(1,42);`
  );
  const settings = hostname =>
    JSON.stringify({
      ConnectionStrings: {
        Database: `Server=tcp:${hostname},1433;Database=${source};User Id=sa;Password=fixture;Encrypt=True;`
      }
    });
  const project = join(root, 'project');
  await mkdir(project);
  await writeFile(join(project, 'appsettings.json'), settings(host));
  app = createApp({ stateDir: join(root, 'state', 'jobs'), databaseAdapters: { command, vault } }).listen(
    0,
    '127.0.0.1'
  );
  await once(app, 'listening');
  const base = `http://127.0.0.1:${app.address().port}`;
  const { token } = await (await fetch(base + '/api/state')).json();
  async function api(path, payload, expected = 200) {
    const response = await fetch(
      base + '/api/projects/' + path,
      payload && {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-StackForge-Token': token
        },
        body: JSON.stringify(payload)
      }
    );
    const body = await response.text();
    assert.ok(!body.includes(password) && !body.includes(appKey) && !body.includes(engineKey));
    assert.equal(response.status, expected, body);
    return JSON.parse(body);
  }
  const { id } = await api('import', { path: project }, 201);
  const binding = async () =>
    (await api(id + '/database-discovery')).bindings.find(
      item => item.instance.provider === 'remote' && item.instance.engine === 'sqlserver'
    ).id;
  const login = async (expected, values = {}) =>
    api(
      id + '/database-remote-profile',
      {
        bindingId: await binding(),
        mode: 'save',
        user: 'sa',
        password,
        ca,
        storage,
        ...values
      },
      expected
    );
  await writeFile(join(project, 'appsettings.json'), settings('wrong-recovery.stackforge.test'));
  assert.match((await login(409)).error, /TLS certificate/);
  await writeFile(join(project, 'appsettings.json'), settings(host));
  assert.match(
    (await login(409, { storage: { ...storage, accessKey: 'enginefixture', secretKey: engineKey } })).error,
    /object store/
  );
  assert.match(
    (await login(409, { storage: { ...storage, bucket: 'stackforge-public-fixture' } })).error,
    /private access/
  );
  const saved = await login(200);
  assert.deepEqual(saved.capabilities, { connect: true, backup: true, restore: true });
  const bindingId = await binding();
  async function archive(
    action,
    { file, preview, catalog = target, confirmation = catalog, expected = 200 } = {}
  ) {
    const response = await fetch(`${base}/api/projects/${id}/database-archive${action ? '/' + action : ''}`, {
      method: 'POST',
      headers: {
        'Content-Type': file ? 'application/octet-stream' : 'application/json',
        'X-StackForge-Token': token,
        'X-StackForge-Binding': bindingId,
        'X-StackForge-SQL-Server-Terms': 'accepted',
        'X-StackForge-Recovery-Catalog': catalog,
        ...(preview && {
          'X-StackForge-Preview': preview.id,
          'X-StackForge-Target': Buffer.from(confirmation).toString('base64')
        })
      },
      body: file ?? '{}'
    });
    if (!action && response.ok) return Buffer.from(await response.arrayBuffer());
    const body = await response.text();
    assert.ok(!body.includes(password) && !body.includes(appKey) && !body.includes(engineKey));
    assert.equal(response.status, expected, body);
    return JSON.parse(body);
  }
  const file = await archive('');
  await master(`UPDATE [${source}].dbo.Orders SET quantity=84;`);
  await archive('preview', { file, catalog: source, expected: 409 });
  const changed = Buffer.from(file);
  changed[changed.length - 1] ^= 1;
  await archive('preview', { file: changed, expected: 409 });
  const preview = await archive('preview', { file });
  assert.equal(preview.recovery.host, host);
  await archive('restore', { file, preview, confirmation: 'wrong', expected: 409 });
  await master(`CREATE DATABASE [${target}];`);
  await archive('restore', { file, preview, expected: 409 });
  await master(`DROP DATABASE [${target}];`);
  const approved = await archive('preview', { file });
  await archive('restore', { file, preview: approved });
  await archive('restore', { file, preview: approved, expected: 409 });
  assert.equal((await master(`SET NOCOUNT ON; SELECT quantity FROM [${target}].dbo.Orders;`)).trim(), '42');
  assert.equal((await master(`SET NOCOUNT ON; SELECT quantity FROM [${source}].dbo.Orders;`)).trim(), '84');
  console.log(
    'Verified remote SQL Server TLS, separate storage access, object cleanup, isolated archive and fresh-catalog recovery.'
  );
} finally {
  if (app) await new Promise(resolve => app.close(resolve));
  await rm(root, { recursive: true, force: true });
}
