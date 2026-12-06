import { lstat, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { composeDatabase } from '../generation/catalog.mjs';
import { samePath } from '../platform/paths.mjs';
import { scanProjectServices } from '../workspace/repository/project-services.mjs';
import { djangoSettingsFiles } from '../workspace/repository/python-sources.mjs';
import {
  databaseEnvironmentFiles as envFiles,
  dotnetSettingsFile,
  jvmSettingsFile
} from '../workspace/repository/repository-layout.mjs';
import { resolveStartup } from '../workspace/service-directories.mjs';
import { dotnetDatabaseProviders } from './dotnet-discovery.mjs';
import { scanComposeServices } from './discovery/scanners/compose.mjs';
import { scanDrizzleDatabase } from './discovery/scanners/drizzle.mjs';
import { scanEnvironmentVariables } from './discovery/scanners/env.mjs';
import { scanConfigFiles, scanDeclaredPackages } from './discovery/scanners/jvm.mjs';
import { scanServiceMigrations } from './discovery/scanners/migrations.mjs';
import { prismaConnection } from './discovery/scanners/prisma.mjs';
import { scanPythonDatabases } from './discovery/scanners/python.mjs';
import { scanNodeSqlite, scanSqliteFiles } from './discovery/scanners/sqlite.mjs';
import {
  boundedFiles,
  clean,
  databaseConnectionValue,
  databaseKey,
  databaseName,
  engineNames,
  environmentRevision,
  pathLabel,
  placeholder,
  projectText,
  sqlName,
  sqlitePath
} from './discovery/shared.mjs';

export { databaseConnectionValue, databaseKey, databaseName, engineNames, environmentRevision, sqlName };

export async function discoverDatabases(project, { includeConnections = false, includeMigrations = false } = {}) {
  const { root, identity, services, limited } = await scanProjectServices(project);
  const folders = await Promise.all(
    services.map(async service => {
      const { files, limited: filesLimited } = await boundedFiles(service.folder);
      return { ...service, files, filesLimited };
    })
  );
  const providers = await dotnetDatabaseProviders(folders, projectText);
  const findings = new Map();
  const connections = new Map();
  const setConnection = (id, entry) => connections.set(id, entry);
  const migrationSources = [];
  const sqlalchemySources = new Set();
  let truncated = limited || providers.limited;

  function add(directory, file, key, metadata) {
    if (!metadata.engine || findings.size >= 128) {
      truncated ||= findings.size >= 128;
      return;
    }
    const { path, ...details } = metadata;
    const source = pathLabel(directory, file);
    const record = { ...details, directory, source, ...(key && { key }) };
    if (path) {
      const normalized = sqlitePath(path, directory);
      if (normalized) record.path = normalized;
      else record.status = 'ambiguous';
    }
    record.id = databaseKey(project.id, source, key, record.engine);
    if (findings.has(record.id)) return;
    findings.set(record.id, record);
    return record.id;
  }

  const rootEnv = new Map(
    await Promise.all(
      envFiles.map(async file => /** @type {const} */ ([file, parseEnv(await projectText(root, file))]))
    )
  );
  for (const { folder, directory, manifest, pom, files, filesLimited } of folders) {
    truncated ||= filesLimited;
    const dotnet = providers.forFolder(folder);
    for (const { file, engine, orm } of dotnet.declarations)
      add(directory, file, engine, { engine, ...(orm && { orm }), status: 'declared' });

    const env =
      directory === '.'
        ? rootEnv
        : new Map(
            await Promise.all(
              envFiles.map(async file => /** @type {const} */ ([file, parseEnv(await projectText(folder, file))]))
            )
          );
    const runtimeEnv = {
      ...rootEnv.get('.env'),
      ...rootEnv.get('.env.local'),
      ...env.get('.env'),
      ...env.get('.env.local')
    };

    const resourceDirectory = join(folder, 'src/main/resources');
    const resources = samePath(await realpath(resourceDirectory).catch(() => ''), resourceDirectory)
      ? await boundedFiles(resourceDirectory)
      : { files: [], limited: false };
    const jvmConfigs = resources.files.filter(file => jvmSettingsFile.test(file));
    const localConfigs = files.filter(
      file =>
        jvmSettingsFile.test(file) ||
        dotnetSettingsFile.test(file) ||
        /^(?:settings\.py|database\.ya?ml|requirements\.txt|pyproject\.toml|Gemfile)$/i.test(file)
    );
    const djangoConfigs = files.includes('manage.py')
      ? djangoSettingsFiles(await projectText(folder, 'manage.py'))
      : [];
    truncated ||= resources.limited || jvmConfigs.length > 20 || localConfigs.length > 20;

    if (includeMigrations) {
      const migrationsLimited = await scanServiceMigrations({
        projectId: project.id,
        folder,
        directory,
        files,
        pom,
        localConfigs,
        jvmConfigs,
        migrationSources
      });
      truncated ||= migrationsLimited;
    }

    await scanPythonDatabases({
      folder,
      directory,
      files,
      env,
      add,
      includeConnections,
      setConnection,
      sqlalchemySources
    });
    const dependencies = { ...manifest?.devDependencies, ...manifest?.dependencies };
    await scanNodeSqlite({ folder, directory, manifest, files, add });
    scanDeclaredPackages({ directory, dependencies, pom, add });
    scanEnvironmentVariables({ directory, env, add, includeConnections, setConnection });

    const localEntries = [...env].map(
      ([name, values]) => /** @type {const} */ ([directory === '.' ? name : directory + '/' + name, values])
    );
    const environmentEntries = directory === '.' ? localEntries : [...rootEnv, ...localEntries];
    await scanDrizzleDatabase({
      folder,
      directory,
      files,
      dependencies,
      environmentEntries,
      add,
      includeConnections,
      setConnection
    });

    const prismaSchemas = ['prisma/schema.prisma', 'schema.prisma'];
    const prismaConfig = await prismaConnection({
      folder,
      directory,
      files,
      runtimeEnv,
      dotenvEnv: env.get('.env'),
      environmentEntries
    });
    if (
      prismaConfig?.schema?.endsWith('.prisma') &&
      !prismaConfig.schema.startsWith('../') &&
      !prismaSchemas.includes(prismaConfig.schema)
    )
      prismaSchemas.push(prismaConfig.schema);

    await scanConfigFiles({
      folder,
      directory,
      dotnet,
      localConfigs,
      jvmConfigs,
      djangoConfigs,
      prismaSchemas,
      runtimeEnv,
      prismaConfig,
      add,
      includeConnections,
      setConnection
    });
    const sqliteLimited = scanSqliteFiles({ directory, files, add });
    truncated ||= sqliteLimited;
    await scanComposeServices({ folder, directory, add });
  }

  if (
    composeDatabase(project.database) &&
    ![...findings.values()].some(item => item.kind === 'compose' && item.directory === '.')
  ) {
    add('.', 'stackforge.json', 'database', { engine: project.database, kind: 'compose', status: 'unverified' });
  }
  const requirements = [...findings.values()].sort(
    (a, b) => a.source.localeCompare(b.source) || a.id.localeCompare(b.id)
  );
  for (const item of requirements) {
    const comparison =
      ['cockroach', 'singlestore'].includes(item.variant) &&
      item.migrationAdapter === 'drizzle' &&
      item.status === 'configured' &&
      item.environmentVariable;
    if (comparison)
      for (const binding of requirements) {
        if (
          binding.kind ||
          binding.orm ||
          binding.key !== comparison ||
          binding.engine !== item.engine ||
          binding.host !== item.host ||
          binding.name !== item.name ||
          binding.port !== item.port ||
          !['.', item.directory].includes(binding.directory)
        )
          continue;
        binding.variant = item.variant;
      }
  }
  for (const item of requirements) {
    const key = item.environmentVariable;
    if (
      !key ||
      !/^[A-Z_][A-Z0-9_]*$/.test(key) ||
      !['postgres', 'mysql', 'mongodb', 'redis'].includes(item.engine) ||
      !['configured', 'placeholder', 'ambiguous'].includes(item.status) ||
      Object.hasOwn(process.env, key)
    )
      continue;
    const folder = resolve(root, item.directory);
    const sources = await Promise.all(
      ['.env', '.env.local'].map(async file => {
        const path = join(folder, file);
        const stat = await lstat(path, { bigint: true }).catch(() => null);
        if (
          stat?.isFile() &&
          stat.nlink === 1n &&
          stat.size <= 512n * 1024n &&
          Object.hasOwn(parseEnv(await projectText(folder, file)), key)
        )
          return { file, revision: environmentRevision(stat, key) };
      })
    );
    const definitions = sources.filter(Boolean);
    if (definitions.length === 1 && (!item.environmentFile || item.environmentFile === definitions[0].file))
      item.environmentEdit = definitions[0];
  }
  for (const item of requirements.filter(entry => entry.path)) {
    const candidate = resolve(root, item.path);
    const stat = await lstat(candidate).catch(() => null);
    if (!stat) {
      item.status = 'missing';
      continue;
    }
    if (!stat.isFile() || !samePath(await realpath(candidate).catch(() => ''), candidate)) {
      delete item.path;
      item.status = 'ambiguous';
    }
  }
  const managed = requirements.filter(
    item => item.kind === 'compose' && item.directory === '.' && ['postgres', 'mysql'].includes(item.engine)
  );
  if (managed.length === 1) {
    const match = managed[0];
    const config = { ...rootEnv.get('.env'), ...rootEnv.get('.env.local') };
    const name = clean(config.DB_NAME ?? config.DB_DATABASE);
    if (databaseName.test(name) && !placeholder.test(name)) match.name = name;
  }
  await resolveStartup(project, [], identity);
  return {
    root,
    identity,
    limited: truncated,
    requirements,
    ...(includeMigrations && { migrationSources }),
    ...(includeConnections && { connections })
  };
}
