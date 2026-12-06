// @ts-check
/** @typedef {{ dev: string, ino: string, birth: string }} DirectoryIdentity */
/**
 * @typedef {object} StartupService
 * @property {string} name
 * @property {string} directory
 * @property {string} [command]
 * @property {number} [port]
 * @property {string} [installCommand]
 * @property {string} [kind]
 * @property {string} [openPath]
 */
/** @typedef {{ identity: DirectoryIdentity, services: StartupService[] }} StartupConfiguration */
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

export {};
