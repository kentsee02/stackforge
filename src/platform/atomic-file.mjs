// @ts-check
import { randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const transientRenameCodes = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * @param {string} filePath
 * @param {string | Uint8Array} content
 * @param {{ mode?: number, dirMode?: number, retries?: number }} [options]
 */
export async function writeAtomicFile(filePath, content, { mode = 0o600, dirMode, retries = 4 } = {}) {
  await mkdir(dirname(filePath), { recursive: true, ...(dirMode !== undefined && { mode: dirMode }) });
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { mode, flag: 'wx', flush: true });
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(temporary, filePath);
        return;
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
        if (process.platform !== 'win32' || attempt >= retries || !transientRenameCodes.has(code)) throw error;
        await delay(25 * attempt);
      }
    }
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

/**
 * @param {string} filePath
 * @param {unknown} value
 * @param {{ mode?: number, dirMode?: number, retries?: number }} [options]
 */
export function writeAtomicJson(filePath, value, options) {
  return writeAtomicFile(filePath, JSON.stringify(value), options);
}
