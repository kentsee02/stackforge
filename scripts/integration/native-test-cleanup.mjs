import { rm } from 'node:fs/promises';

export async function withNativeTestCleanup(root, run) {
  let verificationError;
  try {
    await run();
  } catch (error) {
    verificationError = error;
    throw error;
  } finally {
    try {
      // Windows can retain a data directory handle briefly after a verified shutdown.
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    } catch (cleanupError) {
      if (verificationError) {
        throw new AggregateError([verificationError, cleanupError], 'Native database verification and test directory cleanup both failed.');
      }
      throw cleanupError;
    }
  }
}
