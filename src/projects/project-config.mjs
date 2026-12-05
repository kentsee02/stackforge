import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { absoluteDirectory } from '../platform/paths.mjs';
import { composeDatabase, validateOptions } from '../generation/catalog.mjs';
import { validFrameworks } from './detection/project-detection.mjs';
import { detectFrameworks } from './detection/project-services.mjs';
import { recordedIdentity } from '../platform/project-identity.mjs';
import { validateCustomChecks, validateStartup } from './project-startup.mjs';

export const projectPathKey = path => process.platform === 'win32' ? path.toLowerCase() : path;
const projectId = /^[a-f0-9-]{36}$/;

export function importedProject(id, path, source) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid project record.');
  path = absoluteDirectory(path);
  const cloned = /^[a-f0-9]{32}$/.test(source?.cloneId ?? '') ? { cloneId: source.cloneId, cloneIdentity: recordedIdentity(source.cloneIdentity) } : {};
  if (source?.unmanaged === true || source?.external === true) return {
    id, path, name: basename(path) || path, frontend: 'none', backend: 'none', database: 'none',
    imported: true, unmanaged: true, frameworks: validFrameworks(source.frameworks), startup: storedStartup(source.startup),
    folderIdentity: recordedIdentity(source.folderIdentity), ...cloned
  };
  if (!['name', 'frontend', 'backend', 'database'].every(key => typeof source?.[key] === 'string')) throw new Error('Invalid project record.');
  const { name, frontend, backend, database } = validateOptions({ name: source.name, parentDir: dirname(path), frontend: source.frontend, backend: source.backend, database: source.database, install: false, git: false });
  return { id, path, name, frontend, backend, database, imported: true, folderIdentity: recordedIdentity(source.folderIdentity), ...cloned };
}

function storedStartup(value) {
  const identity = recordedIdentity(value?.identity);
  if (!identity) return;
  try {
    const services = validateStartup(value.services);
    if (services.length) return { identity, services };
  } catch { /* keep the project registered if its startup settings are damaged */ }
}

function withoutImport(value, id) {
  const ports = { ...value.ports };
  delete ports[id];
  const checks = { ...value.checks };
  delete checks[id];
  return { ...value, ports, checks, imports: value.imports.filter(item => item.id !== id) };
}

export function defaultPorts(project) {
  const database = composeDatabase(project.database);
  return {
    ...(project.frontend !== 'none' && { frontend: 5173 }),
    ...(project.backend !== 'none' && { backend: 8080 }),
    ...(database && { database: database.port })
  };
}

export function validatePorts(project, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Enter valid project ports.');
  const defaults = defaultPorts(project);
  const ports = {};
  for (const [name, port] of Object.entries(input)) {
    if (!Object.hasOwn(defaults, name) || !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Enter a port from 1024 to 65535.');
    ports[name] = port;
  }
  const effective = Object.values({ ...defaults, ...ports });
  if (new Set(effective).size !== effective.length) throw new Error('Use a different port for each service.');
  return ports;
}

export class ProjectConfig {
  constructor(file) {
    this.file = file;
    this.value = { ports: {}, checks: {}, imports: [], locations: {}, hiddenWhenMissing: {}, replacedClones: [] };
    this.pending = Promise.resolve();
    this.ready = this.load();
  }

  async load() {
    if (!this.file) return;
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8'));
      if (saved.version !== 1) return;
      if (Array.isArray(saved.replacedClones)) {
        this.value.replacedClones = [...new Set(saved.replacedClones.filter(id => typeof id === 'string' && projectId.test(id)))];
      }
      if (saved.ports && typeof saved.ports === 'object') this.value.ports = saved.ports;
      this.value.hiddenWhenMissing = Object.fromEntries(Object.entries(saved.hiddenWhenMissing ?? {}).filter(([id, hidden]) => /^[a-f0-9-]{36}$/.test(id) && hidden === true));
      for (const [id, path] of Object.entries(saved.locations ?? {})) {
        if (!/^[a-f0-9-]{36}$/.test(id)) continue;
        try { this.value.locations[id] = absoluteDirectory(path); } catch { /* Skip invalid saved paths. */ }
      }
      for (const [id, entry] of Object.entries(saved.checks ?? {})) {
        if (!/^[a-f0-9-]{36}$/.test(id)) continue;
        try {
          const identity = recordedIdentity(entry?.identity);
          const commands = validateCustomChecks(entry?.commands);
          if (identity && commands.length) this.value.checks[id] = { identity, commands };
        } catch { /* Skip invalid saved commands. */ }
      }
      if (Array.isArray(saved.imports)) for (const project of saved.imports) {
        try {
          const imported = importedProject(project.id, project.path, project);
          if (imported.unmanaged) imported.frameworks = await detectFrameworks(imported).catch(() => imported.frameworks);
          this.value.imports.push(imported);
        }
        catch { /* ignore a single damaged project record */ }
      }
    } catch { /* a missing or damaged file should not block startup */ }
  }

  ports(project) {
    try { return validatePorts(project, this.value.ports[project.id] ?? {}); }
    catch { return {}; }
  }

  savePorts(project, ports) {
    return this.update(value => ({ ...value, ports: { ...value.ports, [project.id]: ports } }));
  }

  checks(project) {
    return this.value.checks[project.id];
  }

  saveChecks(project, config) {
    return this.update(value => {
      const checks = { ...value.checks };
      if (config) checks[project.id] = config;
      else delete checks[project.id];
      return { ...value, checks };
    });
  }

  saveStartup(id, startup, frameworks) {
    return this.update(value => {
      if (!value.imports.some(project => project.id === id)) throw new Error('This project was not found in StackForge.');
      return { ...value, imports: value.imports.map(project => project.id === id ? { ...project, startup, frameworks } : project) };
    });
  }

  async addProject(project) {
    await this.update(value => {
      const previous = value.imports.find(item => projectPathKey(item.path) === projectPathKey(project.path));
      // A successful clone claims an unused destination before registering it.
      if (previous && !(project.cloneId && previous.cloneId)) throw new Error('This folder is already in Projects.');
      const next = previous ? withoutImport(value, previous.id) : value;
      return { ...next, imports: [project, ...next.imports],
        replacedClones: previous ? [...next.replacedClones, previous.id] : next.replacedClones };
    });
  }

  removeImport(id) {
    return this.update(value => withoutImport(value, id));
  }

  finishCloneCleanup(id) {
    return this.update(value => ({ ...value, replacedClones: value.replacedClones.filter(item => item !== id) }));
  }

  hideMissingProject(id) {
    return this.update(value => ({ ...value, hiddenWhenMissing: { ...value.hiddenWhenMissing, [id]: true } }));
  }

  relocate(project, path) {
    return this.update(value => {
      const current = project.imported ? value.imports.find(item => item.id === project.id)?.path :
        value.locations[project.id] ?? project.path;
      if (current !== project.path || value.imports.some(item => item.id !== project.id && projectPathKey(item.path) === projectPathKey(path))) {
        throw new Error('Choose the original project folder at its new location.');
      }
      return project.imported ?
        { ...value, imports: value.imports.map(item => item.id === project.id ? { ...item, path } : item) } :
        { ...value, locations: { ...value.locations, [project.id]: path } };
    });
  }

  update(change) {
    const writing = this.pending.catch(() => {}).then(async () => {
      await this.ready;
      const next = change(this.value);
      if (this.file) {
        await mkdir(dirname(this.file), { recursive: true });
        const temporary = this.file + '.' + randomUUID() + '.tmp';
        await writeFile(temporary, JSON.stringify({ version: 1, ...next }), { mode: 0o600 });
        await rename(temporary, this.file);
      }
      this.value = next;
    });
    this.pending = writing;
    return writing;
  }
}
