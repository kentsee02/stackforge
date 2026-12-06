import { lstat, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { directoryIdentity, sameDirectory } from '../platform/project-identity.mjs';

/**
 * @template {{ directory: string }} [Service=import('../contracts/project-record.mjs').StartupService]
 * @param {Pick<import('../contracts/project-record.mjs').ProjectRecord, 'path' | 'folderIdentity' | 'cloneIdentity' | 'startup'>} project
 * @param {Service[]} services
 * @param {import('../contracts/project-record.mjs').DirectoryIdentity} [expectedIdentity]
 */
export async function resolveStartup(project, services, expectedIdentity) {
  const changed =
    'The startup project folder was moved or replaced. Remove it from Projects and import the current folder again.';
  const info = await lstat(project.path, { bigint: true }).catch(() => null);
  const identity = info && directoryIdentity(info);
  const recorded = [
    project.folderIdentity,
    project.cloneIdentity,
    project.startup?.identity,
    expectedIdentity
  ].filter(Boolean);
  if (!identity || recorded.some(expected => !sameDirectory(info, expected))) throw new Error(changed);
  const root = await realpath(project.path).catch(() => null);
  if (!root) throw new Error(changed);
  const commands = await Promise.all(
    services.map(async service => {
      const cwd = await realpath(resolve(root, service.directory)).catch(() => null);
      const within = cwd && relative(root, cwd);
      if (
        !cwd ||
        within.split(/[\\/]/)[0] === '..' ||
        isAbsolute(within) ||
        !(await stat(cwd).catch(() => null))?.isDirectory()
      ) {
        throw new Error('Choose an existing working directory inside the project.');
      }
      return { ...service, cwd };
    })
  );
  const current = await lstat(root, { bigint: true }).catch(() => null);
  if (!current || !sameDirectory(current, identity)) throw new Error(changed);
  return { identity, root, commands };
}
