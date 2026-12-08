import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databaseVault } from '../../src/database/security/vault.mjs';
import { run } from '../../src/platform/process.mjs';

if (process.platform !== 'darwin') {
  console.log('Skipping macOS Keychain integration check on ' + process.platform);
  process.exit(0);
}

const root = await mkdtemp(join(tmpdir(), 'stackforge-keychain-'));
const keychain = join(root, 'stackforge-test.keychain-db');
const keychainPassword = randomUUID();
const parseKeychains = raw =>
  raw
    .split(/\r?\n/)
    .map(line => line.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);

let previousList = [];
let previousDefault;
try {
  previousList = parseKeychains(
    await run('/usr/bin/security', ['list-keychains', '-d', 'user'], { stdoutOnly: true })
  );
  previousDefault = parseKeychains(
    await run('/usr/bin/security', ['default-keychain', '-d', 'user'], { stdoutOnly: true })
  )[0];

  await run('/usr/bin/security', ['create-keychain', '-p', keychainPassword, keychain]);
  await run('/usr/bin/security', ['set-keychain-settings', keychain]);
  await run('/usr/bin/security', ['unlock-keychain', '-p', keychainPassword, keychain]);
  await run('/usr/bin/security', ['list-keychains', '-d', 'user', '-s', keychain, ...previousList]);
  await run('/usr/bin/security', ['default-keychain', '-d', 'user', '-s', keychain]);

  const vault = databaseVault(root);
  const secret = 'p@ss "quote"\nline-two-' + randomUUID();
  const id = await vault.save(secret);
  assert.equal(await vault.read(id), secret);

  await vault.remove(id);
  await vault.remove(id);
  await assert.rejects(vault.read(id), /credential store/);

  await run('/usr/bin/security', ['lock-keychain', keychain]);
  await assert.rejects(vault.save('locked-' + randomUUID()), /credential store/);
  console.log('Verified macOS Keychain vault round-trip, idempotent delete, and locked-keychain rejection.');
} finally {
  if (previousList.length) {
    await run('/usr/bin/security', ['list-keychains', '-d', 'user', '-s', ...previousList]).catch(() => {});
  }
  if (previousDefault) {
    await run('/usr/bin/security', ['default-keychain', '-d', 'user', '-s', previousDefault]).catch(() => {});
  }
  await run('/usr/bin/security', ['delete-keychain', keychain]).catch(() => {});
  await rm(root, { recursive: true, force: true });
}
