import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createApp } from '../../src/http/server.mjs';
import { developmentConnections, developmentOptions } from '../../src/database/development-setup.mjs';
import { neonOrgId, neonRegionId } from '../../src/database/cloud/neon.mjs';
import { run } from '../../src/platform/process.mjs';

const fixtureRepo = 'https://github.com/nextjs/saas-starter.git';
const fixtureCommit = '6e33e58b1e553a41fe22e6b941a7229a002de361';
const fixtureOnly = process.argv.includes('--fixture-only');
const organization = process.env.STACKFORGE_TEST_NEON_ORG;
const region = process.env.STACKFORGE_TEST_NEON_REGION;
const key = process.env.STACKFORGE_TEST_NEON_KEY;
if (
  !fixtureOnly &&
  (process.env.STACKFORGE_TEST_NEON_ALLOW_MUTATIONS !== 'yes' ||
    !neonOrgId.test(organization ?? '') ||
    !neonRegionId.test(region ?? '') ||
    !key)
) {
  process.exitCode = 2;
  console.error('Supply an authorized test organization key, AWS region and explicit mutation consent.');
} else {
  await verify();
}

async function verify() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-cloud-neon-')));
  const path = join(root, 'saas-starter');
  let app, base, token, route, preview;
  let stage = 'pinned Next.js SaaS Starter';
  const credentials = new Map();
  const safeFailures = new Set([
    'Could not verify the registered Neon project and compute.',
    'Could not reach the Neon management API.',
    'The Neon management key lacks permission for this operation.',
    'The cloud database review changed. Preview the operation again.',
    'Neon is still preparing this database. Refresh its status before retrying.',
    'Neon could not perform this operation.',
    'Neon rejected this operation under its current project or plan settings.'
  ]);

  async function json(pathname, payload, expected = 200) {
    const response = await fetch(base + pathname, {
      signal: AbortSignal.timeout(120000),
      ...(payload && {
        method: 'POST',
        headers: {
          'X-StackForge-Token': token,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      })
    });
    const body = await response.json();
    if (JSON.stringify(body).includes(key))
      throw new Error('Cloud management credential exposed in an HTTP response.');
    if (response.status !== expected) {
      const error = safeFailures.has(body.error) ? ' ' + body.error : '';
      throw new Error('Unexpected StackForge HTTP status ' + response.status + '.' + error);
    }
    return body;
  }

  async function action(mode, fields) {
    return json(route, { mode, ...fields });
  }

  async function poll(statuses, refresh) {
    for (let attempt = 0; attempt < 32; attempt++) {
      const info = await json(route);
      if (statuses.includes(info.status)) return info;
      if (refresh.includes(info.status)) await action('refresh').catch(() => {});
      await wait(2500);
    }
    throw new Error('Neon did not settle within the test window.');
  }

  async function query(statement) {
    const file = await readFile(join(path, '.env'), 'utf8');
    const match = /^POSTGRES_URL="([^"\r\n]+)"$/m.exec(file);
    if (!match) throw new Error('The application environment did not contain the expected connection setting.');
    const url = new URL(match[1]);
    const commandEnvironment = { ...process.env };
    for (const name of Object.keys(commandEnvironment)) {
      if (name.startsWith('STACKFORGE_TEST_NEON_') || name.startsWith('PG')) delete commandEnvironment[name];
    }
    return run('psql', ['-X', '-w', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement], {
      stdoutOnly: true,
      timeout: 20000,
      env: {
        ...commandEnvironment,
        PGHOST: url.hostname,
        PGPORT: url.port || '5432',
        PGDATABASE: url.pathname.slice(1),
        PGUSER: decodeURIComponent(url.username),
        PGPASSWORD: decodeURIComponent(url.password),
        PGSSLMODE: 'verify-full',
        PGSSLROOTCERT: process.env.STACKFORGE_TEST_NEON_CA ?? '/etc/ssl/certs/ca-certificates.crt',
        PGCONNECT_TIMEOUT: '15',
        PGCHANNELBINDING: 'require'
      }
    });
  }

  async function cleanup() {
    if (!preview) return;
    const ready = await poll(
      ['configured', 'active', 'idle', 'deleting'],
      ['creation-unverified', 'provisioning']
    );
    if (ready.status === 'configured') return;
    if (
      ready.target?.name !== preview.target.name ||
      ready.target.database !== preview.target.database ||
      ready.organization?.id !== organization
    ) {
      throw new Error('Cloud cleanup could not verify the original test resource.');
    }
    if (ready.status !== 'deleting') {
      if (ready.status === 'active') await action('suspend');
      await poll(['idle'], []);
      const review = await action('delete-preview');
      assert.equal(review.target.name, preview.target.name);
      await action('delete', { plan: review.plan, confirm: review.target.name });
    }
    await poll(['configured'], ['deleting']);
    await action('disconnect');
  }

  try {
    await mkdir(path);
    const git = args => run('git', args, { cwd: path, timeout: 120000 });
    await git(['init', '-q']);
    await git(['fetch', '--depth=1', fixtureRepo, fixtureCommit]);
    await git(['checkout', '--detach', 'FETCH_HEAD']);
    assert.equal((await git(['rev-parse', 'HEAD'])).trim(), fixtureCommit);
    await git(['check-ignore', '-q', '.env']);
    const source = { id: 'saas-starter-source', path, unmanaged: true };
    const detected = await developmentOptions(source, ['postgres']);
    assert.ok(
      detected.options.some(item => item.directory === '.' && item.engine === 'postgres' && item.canCreate)
    );
    assert.ok(
      (await developmentConnections(source, '.', 'postgres')).some(
        item => item.variable === 'POSTGRES_URL' && item.file === '.env'
      )
    );
    console.log('Pinned Next.js SaaS Starter detects PostgreSQL and an eligible ignored POSTGRES_URL.');
    if (fixtureOnly) return;

    stage = 'review and managed provisioning';
    app = createApp({
      stateDir: join(root, 'state', 'jobs'),
      databaseAdapters: {
        async neonFetch(url, options) {
          const response = await fetch(url, options);
          if (!response.ok) {
            // The provider may include credentials in its responses. Report only the status and known diagnostic topics.
            const data = await response
              .clone()
              .json()
              .catch(() => ({}));
            const errorCode =
              /^[A-Z0-9_]{3,48}$/.test(data?.code ?? '') && !key.includes(data.code) ? ` Code ${data.code}.` : '';
            const keywords = [
              'autoscaling',
              'billing',
              'compute',
              'organization',
              'password',
              'plan',
              'postgres',
              'project limit',
              'quota',
              'region',
              'role',
              'suspend',
              'timeout'
            ];
            const description = typeof data?.message === 'string' ? data.message.toLowerCase() : '';
            const topics = keywords.filter(word => description.includes(word));
            console.error(
              `Neon API ${options.method} returned HTTP ${response.status}.${errorCode}` +
                (topics.length ? ' Topics: ' + topics.join(', ') : '')
            );
          }
          return response;
        },
        vault: {
          async save(value) {
            credentials.set('secret', value);
            return 'secret';
          },
          async read(ref) {
            return credentials.get(ref);
          },
          async remove(ref) {
            credentials.delete(ref);
          }
        }
      }
    }).listen(0, '127.0.0.1');
    await once(app, 'listening');
    base = 'http://127.0.0.1:' + app.address().port;
    ({ token } = await json('/api/state'));
    const project = await json('/api/projects/import', { path }, 201);
    route = `/api/projects/${project.id}/database-cloud`;
    await action('authorize', { organization, key });
    const configured = await json(route);
    const targetId = configured.options.find(item => item.directory === '.' && item.engine === 'postgres').id;
    const database = 'stackforge_neon_ci';
    const fields = { targetId, database, region };
    preview = await action('preview', fields);
    console.log('Reviewed disposable Neon project: ' + preview.target.name);
    await action('create', { ...fields, plan: preview.plan, confirm: database, acceptUsage: true });
    let info = await poll(['active', 'idle'], ['provisioning']);
    if (info.status === 'idle') {
      await action('start');
      info = await poll(['active'], []);
    }
    stage = 'TLS connection and SQL write';
    const setting = info.connections.find(item => item.variable === 'POSTGRES_URL');
    await action('save', { requirementId: setting.id, revision: setting.revision });
    assert.equal(
      (
        await query('CREATE TABLE smoke(value integer); INSERT INTO smoke VALUES (42); SELECT value FROM smoke;')
      ).trim(),
      '42'
    );
    stage = 'compute suspension and restart';
    await action('suspend');
    await poll(['idle'], []);
    await action('start');
    await poll(['active'], []);
    assert.equal((await query('SELECT value FROM smoke;')).trim(), '42');
    console.log('Neon live provisioning, certificate and hostname verification, and compute restart passed.');
  } catch (error) {
    process.exitCode = 1;
    const details = error.message.startsWith('Unexpected StackForge HTTP status ') ? ' ' + error.message : '';
    console.error('Neon integration failed during ' + stage + '.' + details);
  } finally {
    if (app) {
      try {
        await cleanup();
        if (preview) console.log('Neon confirmed removal of the reviewed test project.');
      } catch {
        process.exitCode = 1;
        console.error(
          'Inspect the reviewed disposable project in the Neon Console. Cleanup could not be confirmed.'
        );
      }
      await app.shutdownTasks();
      await new Promise(resolve => app.close(resolve));
    }
    await rm(root, { recursive: true, force: true });
  }
}
