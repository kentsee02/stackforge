import { lstat, opendir, readFile, realpath, rm } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertDirectoryIdentity, directoryIdentity } from '../src/platform/project-identity.mjs';

const runNames = {
  'create-stacks': /^Run with spaces [a-zA-Z0-9]{6}$/,
  integration: /^\d{14}-[a-f0-9]{6}$/
};
const artifactNames = [
  'node_modules', 'frontend/node_modules', 'backend/node_modules', 'backend/.venv',
  'frontend/dist', 'backend/dist', 'backend/target',
  'backend/Api/bin', 'backend/Api/obj', 'backend/Tests/bin', 'backend/Tests/obj'
];

async function localDirectory(path) {
  const info = await lstat(path, { bigint: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  const identity = info && directoryIdentity(info);
  return identity && !relative(path, await realpath(path)) ? identity : undefined;
}

async function localJson(path) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 64 * 1024 || relative(path, await realpath(path))) return;
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
}

async function knownRun(group, name, path) {
  if (!runNames[group].test(name) || !await localDirectory(path)) return false;
  if (group === 'create-stacks') return Boolean(await localDirectory(join(path, 'workspace', 'jobs')));
  const report = await localJson(join(path, 'report.json'));
  return report?.runId === name && ['passed', 'failed'].includes(report.status) && Array.isArray(report.results);
}

async function measure(path, total) {
  for await (const entry of await opendir(path)) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await measure(child, total);
    else if (entry.isFile()) {
      total.files++;
      total.bytes += (await lstat(child)).size;
    }
  }
}

export async function findWorkArtifacts(workspace, selectedRun) {
  const work = join(await realpath(workspace), 'work');
  if (!await localDirectory(work)) return [];
  const artifacts = [];
  for (const group of Object.keys(runNames)) {
    const groupRoot = join(work, group);
    if (!await localDirectory(groupRoot)) continue;
    for await (const entry of await opendir(groupRoot)) {
      const run = `${group}/${entry.name}`;
      if (!entry.isDirectory() || selectedRun && run !== selectedRun) continue;
      const runRoot = join(groupRoot, entry.name);
      if (!await knownRun(group, entry.name, runRoot)) continue;
      for await (const project of await opendir(runRoot)) {
        const projectRoot = join(runRoot, project.name);
        if (!project.isDirectory() || !await localDirectory(projectRoot)) continue;
        const manifest = await localJson(join(projectRoot, 'stackforge.json'));
        if (manifest?.generator !== 'StackForge' || manifest.options?.name !== project.name) continue;
        for (const name of artifactNames) {
          const path = join(projectRoot, name);
          const identity = await localDirectory(path);
          if (!identity) continue;
          const item = { run, path, identity, files: 0, bytes: 0 };
          await measure(path, item);
          artifacts.push(item);
        }
      }
    }
  }
  return artifacts;
}

export async function cleanWorkRun(workspace, run) {
  const artifacts = await findWorkArtifacts(workspace, run);
  if (!artifacts.length) throw new Error('No removable build artifacts found for this integration run. Run the preview first.');
  const work = join(await realpath(workspace), 'work');
  const runRoot = join(work, run);
  for (const { path, identity } of artifacts) {
    const current = await realpath(path);
    const withinRun = relative(runRoot, current);
    if (relative(path, current) || !withinRun || withinRun.startsWith('..' + sep) || withinRun === '..' || resolve(runRoot, withinRun) !== current) {
      throw new Error('Test artifact path changed during cleanup.');
    }
    await assertDirectoryIdentity(path, identity, 'Test artifact directory changed during cleanup.');
    await rm(path, { recursive: true, maxRetries: 4 });
  }
  return artifacts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const workspace = fileURLToPath(new URL('../', import.meta.url));
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--apply')) {
    throw new Error('Run npm run clean:work, or npm run clean:work -- --apply "group/run".');
  }
  const runs = new Map();
  const artifacts = args.length ? await cleanWorkRun(workspace, args[1]) : await findWorkArtifacts(workspace);
  for (const item of artifacts) {
    const total = runs.get(item.run) ?? { files: 0, bytes: 0, directories: 0 };
    total.files += item.files;
    total.bytes += item.bytes;
    total.directories++;
    runs.set(item.run, total);
  }
  for (const [run, size] of runs) {
    console.log(`${run}  ${(size.bytes / 1024 ** 2).toFixed(1)} MiB  ${size.files} files in ${size.directories} artifact directories`);
  }
  if (args.length) console.log('Removed the listed dependency and build directories.');
  else console.log('Preview only. To clean one run, pass --apply followed by its listed run name.');
}
