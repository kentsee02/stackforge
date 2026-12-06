// @ts-check
import { createServer } from 'node:net';

/** @param {number} port @returns {Promise<boolean>} */
export async function portAvailable(port) {
  return new Promise(resolve => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}
