import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createApp } from '../../src/http/server.mjs';
import { isTursoDatabaseHostname } from '../../src/database/migrations/drizzle-turso.mjs';
import { run } from '../../src/platform/process.mjs';

const slug = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const location = /^aws-[a-z\d-]+$/;
const peerlyRevision = 'a08eacfcdcb76c4c1e3f90a1e9c0417162a66255';
const platformOrigin = 'https://api.turso.tech';
const sqlToken = /^[a-zA-Z\d_-]+\.[a-zA-Z\d_-]+\.[a-zA-Z\d_-]+$/;

class TursoAcceptanceError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sqlFailure(payload) {
  const error = payload?.error;
  const message = [payload?.message, error?.message, error].find(value => typeof value === 'string') ?? '';
  const code = [payload?.code, error?.code].find(value => typeof value === 'string');
  const denied =
    /\b(?:read[- ]?only|not authori[sz]ed|permission denied|access denied|write (?:queries|operations) (?:are )?(?:forbidden|not allowed))\b/i.test(
      message
    );
  return { code, denied };
}

function diagnostic(error) {
  if (error instanceof TursoAcceptanceError)
    return (
      error.message +
      (/^(?:SQLITE_|SQL_|HRANA_)[A-Z\d_]{1,48}$/.test(error.code ?? '') ? ' Code ' + error.code + '.' : '')
    );
  if (error instanceof assert.AssertionError) return 'A test assertion did not pass.';
  const code = error.cause?.code;
  return /^(?:ERR_|UND_ERR_|E)[A-Z\d_]{1,48}$/.test(code ?? '')
    ? 'Transport code ' + code + '.'
    : 'An unexpected test error occurred.';
}

function settings(env) {
  const {
    STACKFORGE_TEST_TURSO_ORG: organization,
    STACKFORGE_TEST_TURSO_GROUP: group,
    STACKFORGE_TEST_TURSO_DATABASE: database,
    STACKFORGE_TEST_TURSO_REGION: region,
    STACKFORGE_TEST_TURSO_TOKEN: token
  } = env;
  if (
    ![organization, group, database].every(value => slug.test(value ?? '')) ||
    !location.test(region ?? '') ||
    !token
  ) {
    throw new TursoAcceptanceError(
      'Supply the designated Turso organization, group, database, AWS location and Platform API token.'
    );
  }
  return {
    organization,
    group,
    database,
    region,
    token,
    approved: env.STACKFORGE_TEST_TURSO_ALLOW_MUTATIONS === 'true'
  };
}

async function request(url, token, { label, method = 'GET', body, allow = [] }) {
  const response = await fetch(url, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      ...(body && { 'Content-Type': 'application/json' })
    },
    ...(body && { body: JSON.stringify(body) })
  });
  if (!response.ok) {
    if (allow.includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const error = await response.json().catch(() => ({}));
    const description = typeof error?.error === 'string' ? error.error.toLowerCase() : '';
    const topics = [
      'db:mint-token',
      'permission',
      'scope',
      'group',
      'authorization',
      'unauthorized',
      'read-only',
      'full-access',
      'token',
      'region',
      'timestamp',
      'backup',
      'quota',
      'plan',
      'billing'
    ].filter(topic => description.includes(topic));
    const diagnostic = topics.length ? ' Provider topics: ' + topics.join(', ') + '.' : '';
    const failure = label === 'Turso SQL' ? sqlFailure(error) : {};
    const problem = new TursoAcceptanceError(
      `${label} ${method} returned HTTP ${response.status}.` + diagnostic,
      response.status,
      failure.code
    );
    problem.authorizationDenied = failure.denied;
    throw problem;
  }
  return response.status === 204 ? {} : response.json();
}

const bySlug = (config, suffix = '', options = {}) =>
  request(`${platformOrigin}/v1/organizations/${config.organization}${suffix}`, config.token, {
    label: 'Turso Platform API v1',
    ...options
  });
const byId = (config, orgId, suffix = '', options = {}) =>
  request(`${platformOrigin}/v3/organizations/${orgId}${suffix}`, config.token, {
    label: 'Turso Platform API v3',
    ...options
  });

function verifyGroup(group, config) {
  if (
    group?.name !== config.group ||
    !uuid.test(group.uuid ?? '') ||
    !Array.isArray(group.locations) ||
    !group.locations.includes(config.region)
  ) {
    throw new TursoAcceptanceError('The selected Turso group or AWS location could not be verified.');
  }
  return group;
}

function verifyDatabase(database, name, config, expectedId) {
  const reportedRegions = [
    database?.primaryRegion,
    ...(Array.isArray(database?.regions) ? database.regions : [])
  ].filter(value => typeof value === 'string');
  const checks = {
    name: database?.Name === name,
    group: database?.group === config.group,
    id: uuid.test(database?.DbId ?? '') && (!expectedId || database.DbId === expectedId),
    hostname: isTursoDatabaseHostname(database?.Hostname),
    region:
      reportedRegions.length === 0 ||
      reportedRegions.some(value => value === config.region || 'aws-' + value === config.region)
  };
  const mismatches = Object.keys(checks).filter(field => !checks[field]);
  if (mismatches.length)
    throw new TursoAcceptanceError('Could not verify Turso database fields: ' + mismatches.join(', ') + '.');
  return database;
}

async function currentGroup(config, expectedId) {
  const { group } = await bySlug(config, `/groups/${config.group}`);
  verifyGroup(group, config);
  if (expectedId && group.uuid !== expectedId) throw new TursoAcceptanceError('The Turso group identity changed.');
  return group;
}

async function preflight(config) {
  const [group, { database }] = await Promise.all([
    currentGroup(config),
    bySlug(config, `/databases/${config.database}`)
  ]);
  verifyDatabase(database, config.database, config);
  console.log(
    `Verified ${config.organization}/${config.group}/${config.database} in ${config.region} through read-only Turso Platform API requests.`
  );
  return { group, database };
}

async function verifyOrganization(config, { group, database }) {
  const result = await bySlug(config, '', { allow: [401, 403] });
  const details = result?.organization;
  if (
    details &&
    (details.slug !== config.organization ||
      details.overages === true ||
      (details.plan_id && details.plan_id !== 'free'))
  ) {
    throw new TursoAcceptanceError('Select the approved Turso Free organization with overages disabled.');
  }
  const candidates = new Set(
    [
      details?.id,
      details?.uuid,
      group.organization_id,
      group.organization_uuid,
      database.organization_id,
      database.organization_uuid
    ].filter(value => uuid.test(value ?? ''))
  );
  const lists = await Promise.all(
    ['v1', 'v3'].map(version =>
      request(`${platformOrigin}/${version}/organizations`, config.token, {
        label: 'Turso organization lookup',
        allow: [400, 401, 403, 404]
      })
    )
  );
  for (const list of lists) {
    const organizations = Array.isArray(list) ? list : list?.organizations;
    const choice = organizations?.find(item => item.slug === config.organization);
    for (const id of [choice?.id, choice?.uuid]) if (uuid.test(id ?? '')) candidates.add(id);
  }
  candidates.add(config.organization);
  for (const ref of candidates) {
    const exact = (await byId(config, ref, `/databases/${database.DbId}`, { allow: [400, 401, 403, 404, 422] }))
      ?.database;
    if (!exact) continue;
    verifyDatabase(exact, config.database, config, database.DbId);
    verifyScope(exact, ref, group.uuid);
    if (exact.Hostname !== database.Hostname)
      throw new TursoAcceptanceError('The Turso test endpoint changed during identity verification.');
    console.log('Turso v3 confirmed the designated database UUID through the scoped credential.');
    return ref;
  }
  // A group token can omit the organization UUID. The v1 test path is limited to random names created by this run.
  console.log('Turso confirmed the test group and database UUIDs through API v1.');
}

function verifyScope(database, orgId, groupId) {
  if (
    (uuid.test(orgId) && database.organization_id && database.organization_id !== orgId) ||
    (database.group_id && database.group_id !== groupId)
  ) {
    throw new TursoAcceptanceError('Turso returned a different organization or group ID.');
  }
}

async function query(target, token, sql) {
  const payload = await request(`https://${target.Hostname}/v2/pipeline`, token, {
    label: 'Turso SQL',
    method: 'POST',
    body: { requests: [{ type: 'execute', stmt: { sql, want_rows: true } }, { type: 'close' }] }
  });
  const result = payload?.results?.[0];
  if (result?.type === 'error') {
    const failure = sqlFailure(result);
    const problem = new TursoAcceptanceError('Turso SQL rejected a statement.', undefined, failure.code);
    problem.authorizationDenied = failure.denied;
    throw problem;
  }
  if (
    result?.type !== 'ok' ||
    result.response?.type !== 'execute' ||
    !Array.isArray(result.response.result?.rows)
  ) {
    throw new TursoAcceptanceError('Turso SQL returned an unexpected response.');
  }
  return result.response.result.rows.map(row => row.map(cell => cell.value));
}

function isAuthorizationError(error) {
  return (
    error instanceof TursoAcceptanceError &&
    (error.authorizationDenied ||
      [401, 403].includes(error.status) ||
      /^(?:SQLITE_(?:AUTH|READONLY)|AUTHORIZATION|FORBIDDEN)(?:_|$)/.test(error.code ?? ''))
  );
}

async function expectDenial(target, token, sql) {
  try {
    await query(target, token, sql);
  } catch (error) {
    if (isAuthorizationError(error)) return;
    throw new TursoAcceptanceError(
      'Turso returned a failure without confirming an authorization denial. ' + diagnostic(error)
    );
  }
  throw new TursoAcceptanceError('Turso accepted a query outside the database token’s approved scope.');
}

async function peerlyFixture(root) {
  const path = join(root, 'peerly');
  await mkdir(path);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('STACKFORGE_TEST_TURSO_'))
  );
  const git = args =>
    run('git', ['-c', 'core.hooksPath=' + join(root, 'disabled-hooks'), ...args], {
      cwd: path,
      env,
      timeout: 90000,
      stdoutOnly: true
    });
  await git(['init', '-q']);
  await git(['fetch', '--depth=1', 'https://github.com/aryanbatras/peerly.git', peerlyRevision]);
  await git(['checkout', '--detach', peerlyRevision]);
  assert.equal((await git(['rev-parse', 'HEAD'])).trim(), peerlyRevision);
  const [migration] = JSON.parse(await readFile(join(path, 'drizzle/meta/_journal.json'), 'utf8')).entries;
  assert.match(migration.tag, /^[a-z\d_-]+$/);
  assert.ok(Number.isSafeInteger(migration.when));
  const sql = await readFile(join(path, 'drizzle', migration.tag + '.sql'), 'utf8');
  const baseline = /\/\*([\s\S]+)\*\/\s*$/.exec(sql)?.[1];
  assert.ok(baseline);
  return { path, baseline, stamp: migration.when, hash: createHash('sha256').update(sql).digest('hex') };
}

async function liveAcceptance(config, anchor) {
  const organizationId = await verifyOrganization(config, anchor);
  const temp = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(temp, 'stackforge-turso-cloud-')));
  assert.equal(dirname(root), temp);
  const nonce = randomBytes(12).toString('hex');
  const names = { source: 'sf-turso-src-' + nonce, restored: 'sf-turso-restore-' + nonce };
  const created = [];
  const credentials = [config.token];
  let app,
    applicationProjectId,
    stage = 'the pinned Peerly fixture';
  const findByName = async name => (await bySlug(config, `/databases/${name}`, { allow: [404] }))?.database;
  const exactRequest = (name, id, suffix = '', options = {}) =>
    organizationId
      ? byId(config, organizationId, `/databases/${id}${suffix}`, options)
      : bySlug(config, `/databases/${name}${suffix}`, options);

  async function verifyExact(name, id) {
    const data = await exactRequest(name, id, '', { allow: [404] });
    if (!data) return;
    const database = verifyDatabase(data.database, name, config, id);
    verifyScope(database, organizationId, anchor.group.uuid);
    return database;
  }

  async function create(name, seed) {
    await currentGroup(config, anchor.group.uuid);
    if (await findByName(name))
      throw new TursoAcceptanceError('The generated Turso test database name already exists.');
    const intent = { name };
    created.push(intent);
    console.log('Requested disposable Turso database ' + name + '.');
    const data = await bySlug(config, '/databases', {
      label: seed ? 'Turso point-in-time restore' : 'Turso database creation',
      method: 'POST',
      body: { name, group: config.group, use_tursodb: false, ...(seed && { seed }) }
    });
    if (data?.database?.Name !== name || !uuid.test(data.database.DbId ?? ''))
      throw new TursoAcceptanceError('Turso did not confirm the new database ID.');
    intent.id = data.database.DbId;
    for (let attempt = 0; attempt < 20; attempt++) {
      const database = await verifyExact(name, intent.id);
      if (database) {
        if (database.database_type && database.database_type !== 'libsql')
          throw new TursoAcceptanceError('The disposable Turso database must use libSQL.');
        return database;
      }
      await wait(1500);
    }
    throw new TursoAcceptanceError('The newly created Turso database did not become visible.');
  }

  async function mint(target, authorization) {
    const params = new URLSearchParams({ authorization, expiration: '1h' });
    if (!(await verifyExact(target.Name, target.DbId)))
      throw new TursoAcceptanceError('The disposable Turso database disappeared before token creation.');
    const { jwt } = await exactRequest(target.Name, target.DbId, `/auth/tokens?${params}`, {
      method: 'POST',
      label: 'Turso ' + authorization + ' database token creation'
    });
    if (!sqlToken.test(jwt ?? '') || jwt.length > 8192)
      throw new TursoAcceptanceError('Turso did not return a usable database SQL token.');
    credentials.push(jwt);
    return jwt;
  }

  async function cleanup() {
    for (const item of created.reverse()) {
      try {
        if (!item.id) {
          if (await findByName(item.name))
            throw new TursoAcceptanceError('Review the creation result in Turso before deleting it.');
          console.log('Turso reports no database for ' + item.name + '.');
          continue;
        }
        await currentGroup(config, anchor.group.uuid);
        if (
          item.name === anchor.database.Name ||
          item.id === anchor.database.DbId ||
          !Object.values(names).includes(item.name)
        ) {
          throw new TursoAcceptanceError('Cleanup requires a database created by this acceptance run.');
        }
        if (await verifyExact(item.name, item.id)) {
          await exactRequest(item.name, item.id, '', { method: 'DELETE' });
        }
        for (let attempt = 0; ; attempt++) {
          if (!(await verifyExact(item.name, item.id)) && !(await findByName(item.name))) break;
          if (attempt === 9) throw new TursoAcceptanceError('The deleted test database is still visible.');
          await wait(1000);
        }
        console.log('Turso confirmed removal of ' + item.name + '.');
      } catch (error) {
        process.exitCode = 1;
        console.error(
          'Could not confirm cleanup of ' +
            item.name +
            '.' +
            (error instanceof TursoAcceptanceError ? ' ' + error.message : '')
        );
      }
    }
  }

  async function hostedHistory(project, target, token) {
    await writeFile(
      join(project.path, '.env'),
      `TURSO_DATABASE_URL=libsql://${target.Hostname}\nTURSO_AUTH_TOKEN=${token}\n`,
      { mode: 0o600 }
    );
    const base = 'http://127.0.0.1:' + app.address().port;
    const { token: localToken } = await fetch(base + '/api/state').then(response => response.json());
    async function api(path, body, expected = 200) {
      const response = await fetch(base + '/api/projects/' + path, {
        signal: AbortSignal.timeout(45000),
        ...(body && {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-StackForge-Token': localToken },
          body: JSON.stringify(body)
        })
      });
      const text = await response.text();
      assert.ok(!credentials.some(secret => text.includes(secret)), 'StackForge response exposed a credential.');
      assert.equal(response.status, expected);
      return JSON.parse(text);
    }
    applicationProjectId ??= (await api('import', { path: project.path }, 201)).id;
    const id = applicationProjectId;
    const { requirements } = await api(id + '/database-discovery');
    const requirementId = requirements.find(
      item => item.variant === 'turso' && item.migrationAdapter === 'drizzle'
    )?.id;
    assert.ok(requirementId);
    const route = id + '/database-drizzle-preview';
    const review = await api(route, { requirementId });
    if (review.status !== 'hosted-review')
      throw new TursoAcceptanceError('StackForge did not offer a hosted migration review.');
    assert.equal(review.target.host, target.Hostname.toLowerCase());
    const result = await api(route, { requirementId, historyCheck: review.historyPlan });
    if (result.status !== 'pending') {
      const states = [
        'hosted-authentication',
        'hosted-target-missing',
        'hosted-unreachable',
        'history-conflict',
        'hosted-configuration-needed'
      ];
      const reported = states.includes(result.status) ? ' ' + result.status + '.' : '';
      throw new TursoAcceptanceError('StackForge did not verify pending Peerly history.' + reported);
    }
    assert.deepEqual(
      result.migrations.map(item => item.state),
      ['applied', ...Array(10).fill('pending')]
    );
    return result.migrations;
  }

  try {
    const project = await peerlyFixture(root);
    stage = 'disposable libSQL creation';
    const source = await create(names.source);
    stage = 'database-scoped SQL token creation';
    const writer = await mint(source, 'full-access');
    const reader = await mint(source, 'read-only');
    stage = 'seeding the pinned Peerly baseline and test row';
    for (const statement of project.baseline.split('--> statement-breakpoint').filter(part => part.trim()))
      await query(source, writer, statement);
    await query(
      source,
      writer,
      'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC);'
    );
    await query(
      source,
      writer,
      `INSERT INTO __drizzle_migrations(hash, created_at) VALUES ('${project.hash}', ${project.stamp});`
    );
    await query(source, writer, 'CREATE TABLE stackforge_acceptance (value INTEGER NOT NULL);');
    await query(source, writer, 'INSERT INTO stackforge_acceptance VALUES (42);');
    const select = 'SELECT value FROM stackforge_acceptance;';
    stage = 'reading with the scoped database token';
    assert.deepEqual(await query(source, reader, select), [['42']]);
    stage = 'rejecting a write with a read-only database token';
    await expectDenial(source, reader, 'UPDATE stackforge_acceptance SET value=84;');
    stage = 'verifying Peerly history through StackForge';
    app = createApp({ stateDir: false }).listen(0, '127.0.0.1');
    await once(app, 'listening');
    const expectedMigrations = await hostedHistory(project, source, reader);

    stage = 'time-point selection and recovery';
    await wait(1300);
    const [[timestamp]] = await query(source, reader, "SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now');");
    assert.ok(Number.isFinite(Date.parse(timestamp)) && Math.abs(Date.now() - Date.parse(timestamp)) < 45000);
    await wait(1300);
    await query(source, writer, 'UPDATE stackforge_acceptance SET value=84;');
    assert.deepEqual(await query(source, reader, select), [['84']]);
    if (!(await verifyExact(source.Name, source.DbId)))
      throw new TursoAcceptanceError('The original disposable source database disappeared.');
    const restored = await create(names.restored, { type: 'database', name: source.Name, timestamp });
    assert.notEqual(restored.DbId, source.DbId);
    assert.notEqual(restored.Hostname, source.Hostname);
    const restoredReader = await mint(restored, 'read-only');
    assert.deepEqual(await query(restored, restoredReader, select), [['42']]);
    await expectDenial(restored, reader, select);
    assert.deepEqual(await hostedHistory(project, restored, restoredReader), expectedMigrations);
    console.log(
      'Verified Turso database-scoped read isolation, Peerly migration history and point-in-time recovery to a fresh database.'
    );
  } catch (error) {
    process.exitCode = 1;
    console.error('Turso acceptance failed during ' + stage + '. ' + diagnostic(error));
  } finally {
    await cleanup();
    if (app) {
      await app.shutdownTasks();
      await new Promise(resolve => app.close(resolve));
    }
    await rm(root, { recursive: true, force: true });
  }
}

try {
  const config = settings(process.env);
  const anchor = await preflight(config);
  if (config.approved) await liveAcceptance(config, anchor);
} catch (error) {
  console.error(
    error instanceof TursoAcceptanceError
      ? error.message
      : 'Unable to verify the Turso test database with the Platform API.'
  );
  process.exitCode = 1;
}
