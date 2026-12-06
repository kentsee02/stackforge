import { lstat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { connection, projectText } from '../shared.mjs';

const prismaConfigs = ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs'].flatMap(ext => [
  `prisma.config.${ext}`,
  `.config/prisma.${ext}`
]);
const engines = {
  postgres: 'postgres',
  postgresql: 'postgres',
  mysql: 'mysql',
  sqlite: 'sqlite',
  sqlserver: 'sqlserver',
  mongodb: 'mongodb'
};

export async function prismaConnection({ folder, directory, files, runtimeEnv, dotenvEnv, environmentEntries }) {
  if (
    !files.some(file => file.startsWith('prisma.config.')) &&
    !(await lstat(join(folder, '.config')).then(
      info => info.isDirectory(),
      () => false
    ))
  )
    return;
  const sources = (
    await Promise.all(prismaConfigs.map(async file => ({ file, text: await projectText(folder, file) })))
  ).filter(source => source.text.trim());
  if (sources.length !== 1) return;
  const { file, text } = sources[0];
  if (!/\bexport\s+default\s+(?:defineConfig\s*\(\s*)?\{/.test(text)) return;
  const schema = /\bschema\s*:\s*(['"])([\w./-]+)\1\s*[,}]/.exec(text)?.[2];
  if (/\bschema\s*:/.test(text) && !schema) return;
  const datasource = /\bdatasource\s*:\s*\{([^{}]*)\}/.exec(text)?.[1] ?? '';
  const reference =
    /(?:^|,)\s*url\s*:\s*(?:env(?:<\w+>)?\s*\(\s*(['"])([A-Z_][A-Z0-9_]*)\1\s*\)|process\.env\.([A-Z_][A-Z0-9_]*)!?)\s*(?:,|$)/.exec(
      datasource
    );
  const variable = reference?.[2] ?? reference?.[3];
  if (!variable) return;
  const schemaPath = schema
    ? relative(folder, resolve(folder, dirname(file), schema))
        .split(sep)
        .join('/')
    : (await projectText(folder, 'prisma/schema.prisma'))
      ? 'prisma/schema.prisma'
      : 'schema.prisma';
  const migrationBlock = /\bmigrations\s*:\s*\{([^{}]*)\}/.exec(text)?.[1];
  const migrationPath = /(?:^|,)\s*path\s*:\s*(['"])([\w./-]+)\1\s*(?:,|$)/.exec(migrationBlock ?? '')?.[2];
  const migrations = migrationPath
    ? relative(folder, resolve(folder, dirname(file), migrationPath))
        .split(sep)
        .join('/')
    : /\bmigrations\s*:/.test(text)
      ? undefined
      : `${dirname(schemaPath ?? 'prisma/schema.prisma')}/migrations`;
  const loadsDefaultDotenv = /^\s*import\s*['"]dotenv\/config['"]/m.test(text);
  const source = loadsDefaultDotenv ? dotenvEnv : runtimeEnv;
  const inherited = loadsDefaultDotenv && Object.hasOwn(process.env, variable);
  const value = inherited ? process.env[variable] : source[variable];
  const environmentConflict =
    !loadsDefaultDotenv ||
    Boolean(process.env.DOTENV_CONFIG_PATH) ||
    (runtimeEnv[variable] !== undefined && runtimeEnv[variable] !== value);
  const environmentSources = environmentEntries
    .filter(([name, values]) => !name.endsWith('.env.example') && Object.hasOwn(values, variable))
    .map(([name]) => name);
  if (inherited) environmentSources.push('Process environment');
  if (process.env.DOTENV_CONFIG_PATH) environmentSources.push('DOTENV_CONFIG_PATH');
  if (!loadsDefaultDotenv) environmentSources.push(directory === '.' ? file : directory + '/' + file);
  return {
    file,
    schema: schemaPath,
    migrations,
    variable,
    value,
    environmentConflict,
    environmentSources,
    ...(loadsDefaultDotenv && { dotenvFile: '.env' })
  };
}

export function scanPrismaSchema({
  file,
  text,
  directory,
  runtimeEnv,
  prismaConfig,
  add,
  includeConnections,
  setConnection
}) {
  for (const [, key, block] of text.matchAll(/\bdatasource\s+(\w+)\s*\{([^}]+)\}/g)) {
    const engine = engines[/\bprovider\s*=\s*["']([\w+]+)["']/.exec(block)?.[1]];
    const variable = /\burl\s*=\s*env\(\s*["'](\w+)["']\s*\)/.exec(block)?.[1];
    const value = variable ? runtimeEnv[variable] : /\burl\s*=\s*["']([^"']+)["']/.exec(block)?.[1];
    /** @type {ReturnType<typeof connection>} */
    const result = value || variable ? connection(value, engine) : { engine, status: 'declared' };
    if (result.path && !isAbsolute(result.path))
      result.path = file.slice(0, -'schema.prisma'.length) + result.path;
    const schemaId = add(directory, file, key, {
      ...result,
      orm: 'Prisma',
      ...(engine && { declaredEngine: engine }),
      ...(variable && { environmentVariable: variable })
    });
    if (includeConnections && schemaId && value) setConnection(schemaId, { value });
    if (
      !value &&
      !variable &&
      prismaConfig?.schema === file &&
      ['postgres', 'mysql', 'sqlserver', 'mongodb'].includes(engine)
    ) {
      const id = add(directory, prismaConfig.file, prismaConfig.variable, {
        ...connection(prismaConfig.value, engine),
        orm: 'Prisma',
        declaredEngine: engine,
        environmentVariable: prismaConfig.variable,
        ...(prismaConfig.dotenvFile && { environmentFile: prismaConfig.dotenvFile }),
        ...(engine === 'postgres' && { guidedSetup: true })
      });
      if (includeConnections && id)
        setConnection(id, {
          value: prismaConfig.value,
          environmentConflict: prismaConfig.environmentConflict,
          environmentSources: prismaConfig.environmentSources,
          schema: file,
          migrations: prismaConfig.migrations
        });
    }
  }
}
