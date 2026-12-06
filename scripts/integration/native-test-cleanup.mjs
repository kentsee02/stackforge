import { lstat, realpath, rename, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { directoryIdentity, sameDirectory } from '../../src/platform/project-identity.mjs';

export async function renameNativeTestDirectory(catalog, from, to) {
  const parent = await realpath(catalog);
  const source = resolve(parent, from);
  const target = resolve(parent, to);
  const unsafe = 'The native test directory changed before it could be renamed.';
  if (
    parent !== resolve(catalog) ||
    dirname(source) !== parent ||
    dirname(target) !== parent ||
    source === target
  ) {
    throw new Error(unsafe);
  }
  const identity = directoryIdentity(await lstat(source, { bigint: true }));
  if (!identity) throw new Error(unsafe);

  // Windows can retain a directory handle briefly even after the verified database process exits.
  const deadline = Date.now() + 8000;
  while (true) {
    if (
      (await realpath(catalog)) !== parent ||
      (await realpath(source)) !== source ||
      !sameDirectory(await lstat(source, { bigint: true }), identity)
    )
      throw new Error(unsafe);
    const destination = await lstat(target).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (destination) throw new Error(unsafe);
    try {
      return await rename(source, target);
    } catch (error) {
      if (process.platform !== 'win32' || !['EBUSY', 'EPERM'].includes(error.code) || Date.now() >= deadline)
        throw error;
      await delay(250);
    }
  }
}

export async function withNativeTestCleanup(root, run) {
  let verificationError;
  let failed = false;
  try {
    await run();
  } catch (error) {
    failed = true;
    verificationError = error;
  }
  try {
    // Windows can retain a data directory handle briefly after a verified shutdown.
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  } catch (cleanupError) {
    if (failed) {
      throw new AggregateError(
        [verificationError, cleanupError],
        'Native database verification and test directory cleanup both failed.'
      );
    }
    throw cleanupError;
  }
  if (failed) throw verificationError;
}
