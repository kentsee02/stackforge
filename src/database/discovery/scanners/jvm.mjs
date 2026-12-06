import { dotnetSettingsFile, jvmSettingsFile } from '../../../workspace/repository/repository-layout.mjs';
import { connection, projectText, sqlitePath } from '../shared.mjs';
import { scanDotnetSettings } from './dotnet.mjs';
import { scanPrismaSchema } from './prisma.mjs';

/** @type {[string, string[]][]} */
const declaredNodePackages = [
  ['postgres', ['pg', 'postgres']],
  ['mysql', ['mysql', 'mysql2', 'mariadb']],
  ['sqlserver', ['mssql', 'tedious']],
  ['sqlite', ['sqlite3', 'better-sqlite3', '@libsql/client']],
  ['mongodb', ['mongodb', 'mongoose']],
  ['redis', ['redis', '@redis/client', 'ioredis', 'bullmq', 'bull']]
];

const declaredJvmArtifacts = [
  ['postgres', 'postgresql'],
  ['mysql', 'mysql-connector-j'],
  ['sqlserver', 'mssql-jdbc'],
  ['sqlite', 'sqlite-jdbc']
];

export function scanDeclaredPackages({ directory, dependencies, pom, add }) {
  for (const [engine, packages] of declaredNodePackages)
    if (packages.some(name => Object.hasOwn(dependencies, name)))
      add(directory, 'package.json', engine, { engine, status: 'declared' });
  for (const [engine, artifact] of declaredJvmArtifacts)
    if (pom?.includes(`<artifactId>${artifact}</artifactId>`))
      add(directory, 'pom.xml', artifact, { engine, status: 'declared' });
}

export function scanJvmSqlite({ directory, file, text, add }) {
  if (!jvmSettingsFile.test(file.split('/').at(-1))) return;
  const sqlite = [
    ...text.matchAll(/^\s*(?:spring\.datasource\.url|url)\s*[:=]\s*(['"]?)jdbc:sqlite:([^'"?#;\r\n]+)\1\s*$/gm)
  ].slice(0, 8);
  for (const [index, match] of sqlite.entries()) {
    const path = match[2].trim();
    if (sqlitePath(path, directory))
      add(directory, file, `jdbc-sqlite-${index + 1}`, { engine: 'sqlite', path, status: 'configured' });
  }
}

export async function scanConfigFiles({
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
}) {
  const configs = [
    ...localConfigs.slice(0, 20),
    ...jvmConfigs.slice(0, 20).map(file => 'src/main/resources/' + file),
    'src/main/resources/application.properties',
    'src/main/resources/application.yml',
    'src/main/resources/application.yaml',
    ...djangoConfigs,
    'config/database.yml',
    'config/database.yaml'
  ];
  await Promise.all(
    [...prismaSchemas, ...new Set(configs)].map(async file => {
      const text = await projectText(folder, file);
      if (!text) return;
      if (file.endsWith('.prisma')) {
        scanPrismaSchema({
          file,
          text,
          directory,
          runtimeEnv,
          prismaConfig,
          add,
          includeConnections,
          setConnection
        });
        return;
      }
      if (dotnetSettingsFile.test(file)) {
        scanDotnetSettings({ file, text, directory, dotnet, add, includeConnections, setConnection });
      }
      scanJvmSqlite({ directory, file, text, add });
      const urls = [
        ...text.matchAll(
          /(?:jdbc:)?(?:postgres(?:ql)?|mysql|mariadb|sqlite|sqlserver|mongodb(?:\+srv)?|rediss?):\/\/[^\s"'<>]+/gi
        )
      ].slice(0, 16);
      for (const [index, match] of urls.entries()) add(directory, file, `url-${index + 1}`, connection(match[0]));
      const references = [...text.matchAll(/\$\{((?:[A-Z_]+_)?(?:DATABASE_URL|DB_URL))\}/g)];
      for (const [index, match] of references.entries())
        add(directory, file, `reference-${index + 1}`, connection(runtimeEnv[match[1]]));
      for (const [engine, pattern] of /** @type {const} */ ([
        ['postgres', /django\.db\.backends\.postgresql|\b(?:psycopg2?|asyncpg|Npgsql)\b/i],
        ['mysql', /django\.db\.backends\.mysql|\b(?:pymysql|mysqlclient)\b/i],
        ['sqlite', /django\.db\.backends\.sqlite3|\baiosqlite\b/i],
        ['sqlserver', /\bmssql-python\b/i]
      ])) {
        if (pattern.test(text)) add(directory, file, engine, { engine, status: 'declared' });
      }
    })
  );
}
