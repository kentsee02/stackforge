import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { withNativeBootstrapFile } from '../../src/database/native/bootstrap-file.mjs';
import { nativeMysql, nativePostgres } from '../../src/database/native/engine.mjs';
import { launchNativeDatabase } from '../../src/database/native/launch.mjs';
import { findNativeDatabaseTools } from '../../src/database/native/toolchain.mjs';
import { withNativeTestCleanup } from './native-test-cleanup.mjs';

const temp = await realpath(tmpdir());
const root = await realpath(await mkdtemp(join(temp, 'stackforge-native-engines-')));
assert.equal(dirname(root), temp);

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function boot(engine, data, credentials, start) {
  try {
    return await start();
  } catch (error) {
    const file = engine === 'mysql' ? join(data, 'stackforge-error.log') : join(dirname(data), 'postgres.log');
    const log = await readFile(file, 'utf8').catch(() => '');
    const details = [error.message, error.cause?.message, log.slice(-6000)]
      .join('\n')
      .replaceAll(credentials.admin, '[redacted]')
      .replaceAll(credentials.application, '[redacted]');
    throw new Error(details);
  }
}

async function verify() {
  for (const [engine, factory] of [
    ['postgres', nativePostgres],
    ['mysql', nativeMysql]
  ]) {
    const toolchain = await findNativeDatabaseTools(engine);
    assert.equal(toolchain.status, 'ready', engine + ' native binaries');
    console.log('Detected native ' + engine + ' ' + toolchain.version + '.');
    const data = join(root, engine, 'data');
    await mkdir(dirname(data));
    const credentials = { admin: randomBytes(24).toString('hex'), application: randomBytes(24).toString('hex') };
    const driver = factory({ toolchain, data, name: 'fixture_database', port: await freePort(), credentials });
    if (engine === 'postgres') await withNativeBootstrapFile(root, credentials.admin + '\n', driver.initialize);
    else await driver.initialize();
    console.log('Initialized the native ' + engine + ' data directory.');
    const running = await boot(engine, data, credentials, () =>
      engine === 'postgres'
        ? launchNativeDatabase(driver)
        : withNativeBootstrapFile(root, driver.startupSql, initFile => launchNativeDatabase(driver, { initFile }))
    );
    try {
      await driver.configure(running);
      await assert.rejects(driver.inspect('different-instance'), /verify the project native database/);
    } finally {
      await driver.stop(running);
    }
    const restart = await boot(engine, data, credentials, () =>
      launchNativeDatabase(driver, { expected: running })
    );
    try {
      assert.equal(restart, running);
      await driver.configure(running);
    } finally {
      await driver.stop(running);
    }
    console.log(
      'Verified native ' + engine + ' provisioning, scoped credentials and catalog identity across restart.'
    );
  }
}

await withNativeTestCleanup(root, verify);
