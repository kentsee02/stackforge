// @ts-check
import { lstat } from 'node:fs/promises';

/** @typedef {import('../contracts/project-record.mjs').DirectoryIdentity} DirectoryIdentity */
/** @typedef {import('node:fs').BigIntStats | import('node:fs').Stats} DirectoryStats */

export const cloneFolderChanged = 'The folder could not be verified as the original StackForge clone.';

/** @param {DirectoryStats} info @returns {DirectoryIdentity | undefined} */
export function directoryIdentity(info) {
  if (!info.isDirectory() || info.isSymbolicLink() || !('birthtimeNs' in info) || info.ino === 0n) return;
  return { dev: String(info.dev), ino: String(info.ino), birth: String(info.birthtimeNs) };
}

/** @param {unknown} part @returns {part is string} */
const identityPart = part => typeof part === 'string' && /^-?\d{1,24}$/.test(part);

/** @param {unknown} value @returns {DirectoryIdentity | undefined} */
export function recordedIdentity(value) {
  if (!value || typeof value !== 'object') return;
  const { dev, ino, birth } = /** @type {Partial<Record<keyof DirectoryIdentity, unknown>>} */ (value);
  if (identityPart(dev) && identityPart(ino) && ino !== '0' && identityPart(birth)) {
    return { dev, ino, birth };
  }
}

/** @param {DirectoryStats} info @param {DirectoryIdentity | null | undefined} expected */
export function sameDirectory(info, expected) {
  const current = directoryIdentity(info);
  return (
    current &&
    expected &&
    current.dev === expected.dev &&
    current.ino === expected.ino &&
    current.birth === expected.birth
  );
}

/** @param {string} path @param {DirectoryIdentity | undefined} expected @param {string} message */
export async function assertDirectoryIdentity(path, expected, message) {
  const info = await lstat(path, { bigint: true }).catch(() => null);
  if (!info || !sameDirectory(info, expected)) throw new Error(message);
}
