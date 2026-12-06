// @ts-check
import { basename, dirname } from 'node:path';
import { absoluteDirectory } from '../platform/paths.mjs';
import { recordedIdentity } from '../platform/project-identity.mjs';
import { validateOptions } from '../generation/catalog.mjs';
import { validFrameworks } from './detection/project-detection.mjs';
import { validateStartup } from './project-startup.mjs';

/** @typedef {import('../platform/project-identity.mjs').DirectoryIdentity} DirectoryIdentity */
/** @typedef {{ identity: DirectoryIdentity, services: ReturnType<typeof validateStartup> }} StartupConfiguration */
/**
 * @typedef {object} ProjectRecord
 * @property {string} id
 * @property {string} path
 * @property {string} name
 * @property {string} frontend
 * @property {string} backend
 * @property {string} database
 * @property {true} [imported]
 * @property {true} [unmanaged]
 * @property {string[]} [frameworks]
 * @property {StartupConfiguration} [startup]
 * @property {DirectoryIdentity} [folderIdentity]
 * @property {string} [cloneId]
 * @property {DirectoryIdentity} [cloneIdentity]
 */

/** @param {string} id @param {unknown} inputPath @param {Record<string, unknown> | undefined} source @returns {ProjectRecord} */
export function importedProject(id, inputPath, source) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid project record.');
  const path = absoluteDirectory(inputPath);
  const cloned = typeof source?.cloneId === 'string' && /^[a-f0-9]{32}$/.test(source.cloneId) ? { cloneId: source.cloneId, cloneIdentity: recordedIdentity(source.cloneIdentity) } : {};
  if (source?.unmanaged === true || source?.external === true) return {
    id, path, name: basename(path) || path, frontend: 'none', backend: 'none', database: 'none',
    imported: true, unmanaged: true, frameworks: validFrameworks(source.frameworks), startup: storedStartup(source.startup),
    folderIdentity: recordedIdentity(source.folderIdentity), ...cloned
  };
  if (!source) throw new Error('Invalid project record.');
  for (const key of ['name', 'frontend', 'backend', 'database']) {
    if (typeof source[key] !== 'string') throw new Error('Invalid project record.');
  }
  const { name, frontend, backend, database } = validateOptions({
    name: source.name, parentDir: dirname(path), frontend: source.frontend,
    backend: source.backend, database: source.database, install: false, git: false
  });
  return {
    id, path, name, frontend, backend, database, imported: true,
    folderIdentity: recordedIdentity(source.folderIdentity), ...cloned
  };
}

/** @param {unknown} value @returns {StartupConfiguration | undefined} */
function storedStartup(value) {
  if (!value || typeof value !== 'object' || !('identity' in value) || !('services' in value)) return;
  const identity = recordedIdentity(value.identity);
  if (!identity) return;
  try {
    const services = validateStartup(value.services);
    if (services.length) return { identity, services };
  } catch { /* keep the project registered if its startup settings are damaged */ }
}
