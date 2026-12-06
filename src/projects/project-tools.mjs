// @ts-check
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { directoryIdentity } from '../platform/project-identity.mjs';
import { projectPathKey } from '../platform/paths.mjs';
import { inspectRecordedProject } from '../workspace/project-folder.mjs';
import { scanProjectServices } from '../workspace/repository/project-services.mjs';
import { findMavenWrapper } from '../workspace/repository/project-detection.mjs';
import { resolveStartup } from '../workspace/service-directories.mjs';
import { checkNames, inspectToolchains, mavenProject } from './detection/project-toolchains.mjs';

const mavenGoals = ['package', 'test'];
/** @param {string} value */
const checkKey = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
export const projectCheckId =
  /^(?:(?:root|frontend|backend|(?:service|tool|custom):[a-f0-9]{24}):(?:build|test|lint)|maven:(?:package|test))$/;
export const checkChanged = 'The scheduled project check changed. Review it and schedule it again.';

/** @param {import('../contracts/project-record.mjs').ProjectRecord & { customChecks?: { identity?: import('../contracts/project-record.mjs').DirectoryIdentity, commands?: Array<{ name: string, directory: string, command: string }> } }} project */
export async function projectChecks(project) {
  await inspectRecordedProject(project);
  const { root, services } = await scanProjectServices(project);
  /** @type {Array<{ directory: string } & Record<string, any>>} */
  const checks = [];
  for (const { folder: cwd, directory, manifest, manager, managerConflict, pom } of services) {
    const scope = directory === '.' ? 'root' : ['frontend', 'backend'].includes(directory) ? directory : 'service';
    if (manifest && !managerConflict) {
      const scripts = manifest.scripts;
      const tool = manager ?? 'npm';
      const key = scope === 'service' ? 'service:' + checkKey(directory) : scope;
      for (const name of checkNames) {
        if (typeof scripts?.[name] === 'string' && scripts[name].trim()) {
          checks.push({
            id: `${key}:${name}`,
            scope,
            directory,
            tool,
            name,
            cwd,
            command: `${tool} run ${name}`,
            evidence: 'package.json',
            script: scripts[name]
          });
        }
      }
    }
    const wrapper = mavenProject(pom) && (await findMavenWrapper(cwd, root));
    if (wrapper) {
      const managed = scope === 'backend' && project.backend === 'spring';
      for (const name of mavenGoals) {
        const kind = name === 'package' ? 'build' : 'test';
        const id = managed ? `maven:${name}` : `tool:${checkKey(directory + '\0maven')}:${kind}`;
        checks.push({
          id,
          scope,
          directory,
          tool: 'maven',
          name,
          cwd,
          wrapper,
          args: ['-B', name],
          command: `Maven Wrapper ${name}`,
          evidence: 'pom.xml · ' + wrapper
        });
      }
    }
    const toolchains = await inspectToolchains(cwd, root);
    for (const check of toolchains.checks) {
      const id = `tool:${checkKey(directory + '\0' + check.tool)}:${check.name}`;
      checks.push({ ...check, id, scope, directory, cwd });
    }
  }
  for (const check of project.customChecks?.commands ?? []) {
    const resolved = await resolveStartup(project, [check], project.customChecks?.identity).catch(() => null);
    if (!resolved) continue;
    const id = `custom:${checkKey(JSON.stringify(check))}:${check.name}`;
    checks.push({ ...resolved.commands[0], id, scope: 'service', tool: 'custom' });
  }
  const order = ['root', 'frontend', 'backend', 'service'];
  return checks.sort((left, right) => order.indexOf(left.scope) - order.indexOf(right.scope));
}

/** @param {string} root @param {string} cwd @param {string} filename */
async function definitionFile(root, cwd, filename) {
  const path = resolve(cwd, filename);
  const inside = relative(root, path);
  if (inside.split(sep)[0] === '..' || isAbsolute(inside)) throw new Error(checkChanged);
  const info = await lstat(path).catch(error => {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code !== 'ENOENT') throw error;
  });
  if (!info) return [inside, null];
  if (
    !info.isFile() ||
    info.size > 4 * 1024 * 1024 ||
    projectPathKey(await realpath(path)) !== projectPathKey(path)
  ) {
    throw new Error(checkChanged);
  }
  return [
    inside,
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex')
  ];
}

/** @param {import('../contracts/project-record.mjs').ProjectRecord & { customChecks?: { identity?: import('../contracts/project-record.mjs').DirectoryIdentity, commands?: Array<{ name: string, directory: string, command: string }> } }} project @param {string} id @param {boolean} [review] */
export async function prepareProjectCheck(project, id, review = false) {
  const check = (await projectChecks(project)).find(item => item.id === id);
  if (!check) throw new Error('This project check is no longer available.');
  const expected =
    check.tool === 'custom'
      ? project.customChecks?.identity
      : (project.startup?.identity ?? project.cloneIdentity ?? project.folderIdentity);
  const {
    identity,
    root,
    commands: [verified]
  } = await resolveStartup(project, [check], expected);
  if (projectPathKey(verified.cwd) !== projectPathKey(check.cwd))
    throw new Error('This project check is no longer available.');
  if (!review) return { check };
  const directory = directoryIdentity(await lstat(verified.cwd, { bigint: true }));
  if (!directory) throw new Error(checkChanged);
  /** @type {string[]} */
  const files = check.evidence?.split(' · ') ?? [];
  if (check.wrapper) {
    const launcher = dirname(check.wrapper);
    files.push(join(launcher, '.mvn/wrapper/maven-wrapper.properties'), join(launcher, '.mvn/maven.config'));
  }
  if (check.tool === 'Gradle')
    files.push(
      join(dirname(check.program), 'gradle/wrapper/gradle-wrapper.properties'),
      'settings.gradle',
      'settings.gradle.kts'
    );
  const definitions = await Promise.all(
    [...new Set(files)].map(filename => definitionFile(root, check.cwd, filename))
  );
  const approval = createHash('sha256')
    .update(JSON.stringify([identity, directory, projectPathKey(root), check, definitions]))
    .digest('hex');
  return { check, approval };
}

/** @param {import('../contracts/project-record.mjs').ProjectRecord} project @param {typeof import('../platform/process.mjs').run} command */
export async function projectGitStatus(project, command) {
  const { directory } = await inspectRecordedProject(project);
  try {
    await lstat(join(directory, '.git'));
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'ENOENT') return { status: 'absent' };
    throw error;
  }

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const options = { cwd: directory, env, stdoutOnly: true, timeout: 5000 };
  try {
    const root = String(await command('git', ['rev-parse', '--show-toplevel'], options)).replace(/\r?\n$/, '');
    if (projectPathKey(await realpath(root)) !== projectPathKey(directory)) return { status: 'absent' };
    const output = String(
      await command(
        'git',
        [
          '--no-optional-locks',
          '-c',
          'core.fsmonitor=false',
          'status',
          '--porcelain=v2',
          '--branch',
          '--ahead-behind',
          '--untracked-files=normal',
          '--ignore-submodules=dirty'
        ],
        { ...options, stdoutLimit: 1024 * 1024 }
      )
    );
    if (!output.startsWith('# branch.oid ')) throw new Error();
    const lines = output.split(/\r?\n/);
    /** @param {string} name */
    const header = name =>
      lines.find(line => line.startsWith(`# branch.${name} `))?.slice(`# branch.${name} `.length);
    const head = header('head');
    if (!head) throw new Error();
    const comparison = /^\+(\d+) -(\d+)$/.exec(header('ab') ?? '');
    return {
      status: 'available',
      branch: head === '(detached)' ? null : head,
      initial: header('oid') === '(initial)',
      changes: lines.filter(line => /^[12u?] /.test(line)).length,
      upstream: header('upstream') ?? null,
      ahead: comparison ? Number(comparison[1]) : null,
      behind: comparison ? Number(comparison[2]) : null
    };
  } catch {
    throw new Error('Could not read Git status. Check that Git is installed and the repository is accessible.');
  }
}
