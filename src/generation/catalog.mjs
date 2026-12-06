import { composePorts } from '../contracts/development-ports.mjs';
import { sqlServerTerms } from '../contracts/sql-server-compose.mjs';

const backendDatabases = ['mysql', 'postgres', 'sqlite', 'sqlserver', 'none'];

export const catalog = {
  frontend: [
    { id: 'vue', name: 'Vue', detail: 'Vue 3 · Vite · TypeScript' },
    { id: 'react', name: 'React', detail: 'React · Vite · TypeScript' },
    { id: 'none', name: 'No frontend', detail: 'Generate only a backend' }
  ],
  backend: [
    { id: 'spring', name: 'Spring Boot', detail: 'Java 21 · Maven Wrapper', databases: backendDatabases },
    { id: 'express', name: 'Express', detail: 'Node.js · TypeScript · REST API', databases: backendDatabases },
    { id: 'nestjs', name: 'NestJS', detail: 'Node.js · TypeScript · Modules', databases: backendDatabases },
    { id: 'fastapi', name: 'FastAPI', detail: 'Python 3.12 · uv · OpenAPI', databases: backendDatabases },
    { id: 'aspnet', name: 'ASP.NET Core', detail: '.NET 10 LTS · C# · OpenAPI', databases: backendDatabases },
    { id: 'none', name: 'No backend', detail: 'Generate only a frontend', databases: ['none'] }
  ],
  database: [
    { id: 'mysql', name: 'MySQL', detail: 'Docker Compose · MySQL 8.4', port: composePorts.mysql },
    { id: 'postgres', name: 'PostgreSQL', detail: 'Docker Compose · PostgreSQL 17', port: composePorts.postgres },
    { id: 'sqlite', name: 'SQLite', detail: 'Local database file' },
    {
      id: 'sqlserver',
      name: 'SQL Server',
      detail: 'Docker Compose · SQL Server 2022 Developer',
      port: composePorts.sqlserver,
      terms: sqlServerTerms
    },
    { id: 'none', name: 'No database', detail: 'Do not generate a database' }
  ],
  starter: [
    {
      id: 'task-list',
      name: 'Task list',
      detail: 'Vue + Express + SQLite',
      stack: { frontend: 'vue', backend: 'express', database: 'sqlite' }
    }
  ]
};

export const hasNodeBackend = backend => backend === 'express' || backend === 'nestjs';
export const composeDatabase = id => catalog.database.find(entry => entry.id === id && entry.port);

export function validateOptions(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Project configuration must be an object.');
  const options = {
    name: input.name,
    parentDir: input.parentDir,
    frontend: input.frontend ?? 'vue',
    backend: input.backend ?? 'spring',
    database: input.database ?? 'mysql',
    groupId: input.groupId ?? 'com.example',
    install: input.install ?? true,
    git: input.git ?? true,
    commit: input.commit ?? false,
    publish: input.publish ?? false,
    authorName: input.authorName ?? '',
    authorEmail: input.authorEmail ?? '',
    repoName: input.repoName || input.name,
    visibility: input.visibility ?? 'private'
  };
  if (
    typeof options.name !== 'string' ||
    !/^[a-z][a-z0-9-]{1,47}$/.test(options.name) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(options.name)
  )
    throw new Error(
      'Use 2–48 lowercase letters, numbers, or hyphens. Start with a letter and avoid reserved system names.'
    );
  if (typeof options.parentDir !== 'string' || !options.parentDir.trim() || options.parentDir.includes('\0'))
    throw new Error('Choose a valid destination directory.');
  for (const key of ['frontend', 'backend', 'database'])
    if (!catalog[key].some(item => item.id === options[key])) throw new Error(`Unsupported ${key} option.`);
  if (options.frontend === 'none' && options.backend === 'none')
    throw new Error('Choose at least one frontend or backend.');
  if (options.backend === 'none' && options.database !== 'none')
    throw new Error('A database requires a backend. Choose a backend or remove the database.');
  if (!catalog.backend.find(item => item.id === options.backend).databases.includes(options.database)) {
    throw new Error('The selected backend does not support this database. Choose another stack.');
  }
  if (input.starter !== undefined) {
    const starter = catalog.starter.find(item => item.id === input.starter);
    if (!starter || !Object.entries(starter.stack).every(([key, value]) => options[key] === value)) {
      throw new Error('The example starter requires its matching stack.');
    }
    options.starter = starter.id;
  }
  if (options.database === 'sqlserver') options.acceptSqlServerTerms = input.acceptSqlServerTerms === true;
  if (
    typeof options.groupId !== 'string' ||
    !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(options.groupId) ||
    options.groupId
      .split('.')
      .some(p =>
        [
          'class',
          'package',
          'import',
          'int',
          'public',
          'private',
          'static',
          'void',
          'new',
          'if',
          'else',
          'for',
          'while',
          'return',
          'var',
          'record',
          'enum',
          'interface',
          'default',
          'switch',
          'case',
          'break',
          'null',
          'true',
          'false',
          'try',
          'catch',
          'finally',
          'throw',
          'throws',
          'extends',
          'implements',
          'super',
          'this',
          'instanceof',
          'abstract',
          'boolean',
          'byte',
          'char',
          'double',
          'float',
          'long',
          'short',
          'native',
          'protected',
          'final',
          'synchronized',
          'transient',
          'volatile',
          'assert',
          'const',
          'goto',
          'do',
          'continue',
          'strictfp'
        ].includes(p)
      )
  )
    throw new Error('Use a valid Java package name for Group ID, such as com.example.');
  for (const key of ['install', 'git', 'commit', 'publish'])
    if (typeof options[key] !== 'boolean')
      throw new Error('Dependency installation and Git options must be boolean values.');
  if (options.commit && !options.git) throw new Error('Initialize Git before creating the first commit.');
  if (options.publish && (!options.git || !options.commit))
    throw new Error('GitHub publishing requires Git initialization and a first commit.');
  if (
    typeof options.authorName !== 'string' ||
    options.authorName.length > 100 ||
    /[\x00-\x1f\x7f<>]/.test(options.authorName)
  )
    throw new Error(
      'Author names must not contain control characters or angle brackets, and must not exceed 100 characters.'
    );
  if (
    typeof options.authorEmail !== 'string' ||
    options.authorEmail.length > 254 ||
    (options.authorEmail && !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(options.authorEmail))
  )
    throw new Error('Enter a valid author email address.');
  if (
    typeof options.repoName !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(options.repoName) ||
    options.repoName.toLowerCase().endsWith('.git')
  )
    throw new Error(
      'Repository names must contain 1–100 letters, numbers, hyphens, underscores, or dots, and must not end in .git.'
    );
  if (!['private', 'public'].includes(options.visibility))
    throw new Error('Repository visibility must be private or public.');
  return options;
}
