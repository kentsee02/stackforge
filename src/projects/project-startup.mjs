// @ts-check
import { isAbsolute, win32 } from 'node:path';
import { checkNames } from './detection/project-toolchains.mjs';
import { localAccessPath } from '../workspace/repository/startup-endpoints.mjs';

/** @param {unknown} directory */
function workingDirectory(directory) {
  const raw = typeof directory === 'string' ? directory : '';
  const folder = raw.trim().replaceAll('\\', '/') || '.';
  if (
    !raw ||
    !folder ||
    folder.length > 240 ||
    /[:\x00-\x1f\x7f]/.test(raw) ||
    isAbsolute(folder) ||
    win32.isAbsolute(folder) ||
    folder.split('/').includes('..')
  )
    throw new Error('Use a working directory inside the project.');
  return folder;
}

/** @param {unknown} input */
export function validateCustomChecks(input) {
  if (!Array.isArray(input) || input.length > 12) throw new Error('Configure up to twelve custom checks.');
  /** @type {Set<string>} */
  const seen = new Set();
  return input.map(value => {
    const { name, directory, command } = /** @type {Record<string, unknown>} */ (
      value && typeof value === 'object' ? value : {}
    );
    const folder = workingDirectory(directory);
    if (typeof name !== 'string' || !checkNames.includes(name))
      throw new Error('Choose Build, Test, or Lint for the custom check.');
    if (
      typeof command !== 'string' ||
      !command.trim() ||
      command.trim().length > 500 ||
      /[\x00-\x1f\x7f]/.test(command)
    )
      throw new Error('Enter a single-line custom check command of up to 500 characters.');
    const check = { name, directory: folder, command: command.trim() };
    const key = JSON.stringify(check);
    if (seen.has(key)) throw new Error('Remove duplicate custom checks.');
    seen.add(key);
    return check;
  });
}

/** @param {unknown} input */
export function validateStartup(input) {
  if (!Array.isArray(input) || input.length > 6) throw new Error('Configure up to six startup services.');
  /** @type {Set<string>} */
  const names = new Set();
  /** @type {Set<number>} */
  const ports = new Set();
  return input.map(service => {
    const {
      name,
      directory,
      command = '',
      port,
      installCommand = '',
      kind = '',
      openPath = ''
    } = /** @type {Record<string, unknown>} */ (service && typeof service === 'object' ? service : {});
    const label = typeof name === 'string' ? name.trim() : '';
    const script = typeof command === 'string' ? command.trim() : '';
    const installer = typeof installCommand === 'string' ? installCommand.trim() : '';
    if (
      typeof name !== 'string' ||
      !label ||
      label.length > 40 ||
      /[\x00-\x1f\x7f]/.test(name) ||
      names.has(label.toLowerCase())
    )
      throw new Error('Enter a unique service name of up to 40 characters.');
    const folder = workingDirectory(directory);
    if (typeof command !== 'string' || script.length > 500 || /[\x00-\x1f\x7f]/.test(command))
      throw new Error('Enter a single-line startup command of up to 500 characters.');
    if (typeof installCommand !== 'string' || installer.length > 500 || /[\x00-\x1f\x7f]/.test(installCommand))
      throw new Error('Enter a single-line install command of up to 500 characters.');
    if (!script && !installer) throw new Error('Enter a startup command, an install command, or both.');
    if (!script && port !== undefined) throw new Error('An HTTP port requires a startup command.');
    const portValue = typeof port === 'number' ? port : undefined;
    if (
      port !== undefined &&
      (portValue === undefined ||
        !Number.isInteger(portValue) ||
        portValue < 1024 ||
        portValue > 65535 ||
        ports.has(portValue))
    )
      throw new Error('Use a different HTTP port from 1024 to 65535 for each service.');
    if (typeof kind !== 'string' || !['', 'web', 'api'].includes(kind))
      throw new Error('Choose a valid service type.');
    if (openPath !== '' && (typeof openPath !== 'string' || !localAccessPath(openPath)))
      throw new Error('Enter a local access path starting with a single slash.');
    names.add(label.toLowerCase());
    if (portValue !== undefined) ports.add(portValue);
    return {
      name: label,
      directory: folder,
      ...(script && { command: script }),
      ...(portValue !== undefined && { port: portValue }),
      ...(installer && { installCommand: installer }),
      ...(kind && { kind }),
      ...(openPath && { openPath })
    };
  });
}
