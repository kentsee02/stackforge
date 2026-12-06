import { lstat, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertDirectoryIdentity, directoryIdentity } from '../src/platform/project-identity.mjs';

const runGroups = new Set(['create-stacks', 'integration']);
const preserved = new Set([
  '.git',
  '.stackforge',
  'state',
  'data',
  'database',
  'backups',
  'node_modules',
  '.venv',
  'dist',
  'target',
  'bin',
  'obj',
  'dotnet',
  'dotnet-cli',
  'nuget',
  'python',
  'uv-cache',
  'empty-npm-cache'
]);
const pathChanged = 'Test artifact path changed during cleanup.';

const isInside = (parent, path) => {
  const child = relative(parent, path);
  return Boolean(child) && child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
};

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

function artifactNames(files, generated) {
  const names = new Set();
  if (generated || files.has('package.json')) names.add('node_modules');
  if (generated || files.has('tsconfig.json') || files.has('vite.config.js') || files.has('vite.config.ts'))
    names.add('dist');
  if (generated || files.has('pyproject.toml') || files.has('requirements.txt')) names.add('.venv');
  if (files.has('pom.xml')) names.add('target');
  if ([...files].some(name => /\.(?:csproj|fsproj|vbproj)$/i.test(name))) {
    names.add('bin');
    names.add('obj');
  }
  return names;
}

async function discoverArtifacts(path, run, artifacts, inherited = false) {
  if (!(await localDirectory(path))) return;
  const entries = await readdir(path, { withFileTypes: true });
  const files = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name));
  const manifest = files.has('stackforge.json') && (await localJson(join(path, 'stackforge.json')));
  const generated = inherited || manifest?.generator === 'StackForge';
  const candidates = artifactNames(files, generated);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = join(path, entry.name);
    if (candidates.has(entry.name)) {
      const identity = await localDirectory(child);
      if (identity) artifacts.push({ run, path: child, identity, files: 0, bytes: 0 });
      continue;
    }
    if (preserved.has(entry.name)) continue;
    // A generated manifest covers its service directories. Other projects need their own build metadata.
    const generatedService = generated && ['frontend', 'backend'].includes(entry.name);
    await discoverArtifacts(child, run, artifacts, generatedService);
  }
}

async function measure(path, total) {
  const entries = await readdir(path, { withFileTypes: true });
  const files = entries.filter(entry => entry.isFile());
  total.files += files.length;
  for (let start = 0; start < files.length; start += 32) {
    const batch = files.slice(start, start + 32).map(entry => lstat(join(path, entry.name)));
    for (const info of await Promise.all(batch)) if (info.isFile()) total.bytes += info.size;
  }
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isDirectory() && (await localDirectory(child))) await measure(child, total);
  }
}

export async function findWorkArtifacts(workspace, selectedRun, { measureSizes = true } = {}) {
  const work = join(await realpath(workspace), 'work');
  if (!(await localDirectory(work))) return [];
  const artifacts = [];
  const entries = await readdir(work, { withFileTypes: true });
  for (const entry of entries) {
    const root = join(work, entry.name);
    if (!entry.isDirectory() || !(await localDirectory(root))) continue;
    if (runGroups.has(entry.name)) {
      for (const folder of await readdir(root, { withFileTypes: true })) {
        const run = entry.name + '/' + folder.name;
        if (folder.isDirectory() && (!selectedRun || selectedRun === run)) {
          await discoverArtifacts(join(root, folder.name), run, artifacts);
        }
      }
    } else if (!selectedRun || selectedRun === entry.name) {
      await discoverArtifacts(root, entry.name, artifacts);
    }
  }
  if (measureSizes) for (const item of artifacts) await measure(item.path, item);
  return artifacts;
}

export async function cleanWorkRun(workspace, run) {
  const artifacts = await findWorkArtifacts(workspace, run, { measureSizes: false });
  if (!artifacts.length) throw new Error('No removable build artifacts found. Run the preview first.');
  const work = join(await realpath(workspace), 'work');
  const workIdentity = await localDirectory(work);
  for (const { path, identity, run: runName } of artifacts) {
    const runRoot = resolve(work, runName);
    const current = await realpath(path);
    if (!isInside(work, runRoot) || !isInside(runRoot, current) || relative(path, current))
      throw new Error(pathChanged);
    await assertDirectoryIdentity(work, workIdentity, pathChanged);
    await assertDirectoryIdentity(path, identity, 'Test artifact directory changed during cleanup.');
    await rm(path, { recursive: true, maxRetries: 4 });
  }
  return artifacts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const workspace = fileURLToPath(new URL('../', import.meta.url));
  const [option, run, extra] = process.argv.slice(2);
  const apply = option === '--apply' || option === '--apply-all';
  if (
    extra ||
    (option === '--apply' && !run) ||
    (option !== '--apply' && run) ||
    (option && !['--measure', '--apply', '--apply-all'].includes(option))
  ) {
    throw new Error('Run npm run clean:work with optional --measure, --apply "run", or --apply-all.');
  }
  const measureSizes = option === '--measure';
  const artifacts = apply
    ? await cleanWorkRun(workspace, run)
    : await findWorkArtifacts(workspace, undefined, { measureSizes });
  for (const item of artifacts) {
    const path = relative(workspace, item.path);
    const size = measureSizes ? '  ' + (item.bytes / 1024 ** 2).toFixed(1) + ' MiB, ' + item.files + ' files' : '';
    console.log(path + size);
  }
  console.log(
    apply
      ? 'Removed ' + artifacts.length + ' dependency and build directories.'
      : 'Previewed ' + artifacts.length + ' directories. Use --measure for sizes, --apply "run", or --apply-all.'
  );
}
