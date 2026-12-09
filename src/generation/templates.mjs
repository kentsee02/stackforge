import { composeDatabase, hasNodeBackend } from './catalog.mjs';
import {
  sqlServerHealthcheck,
  sqlServerImage,
  sqlServerQueryShell,
  sqlServerTerms
} from '../contracts/sql-server-compose.mjs';
import { taskListApiTest, taskListFrontend, taskListRoutes } from './task-list-template.mjs';

export const json = value => JSON.stringify(value, null, 2) + '\n';

export function frontendFiles(options, versions) {
  const vue = options.frontend === 'vue';
  const extension = vue ? 'vue' : 'tsx';
  const hasBackend = options.backend !== 'none';
  const message = hasBackend ? 'Connecting to the backend…' : 'Your frontend is ready';
  const request = hasBackend
    ? "fetch('/api/health').then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(data => setMessage(data.message)).catch(() => setMessage('The backend is not running. Run npm run dev in the project root.'));"
    : '';
  const app = vue
    ? `<script setup lang="ts">\nimport { ref, onMounted } from 'vue';\nconst message = ref(${JSON.stringify(message)});\nconst setMessage = (value: string) => { message.value = value; };\nonMounted(() => { ${request} });\n</script>\n<template><main><p>Created with StackForge</p><h1>${options.name}</h1><p>{{ message }}</p></main></template>\n`
    : `import { useEffect, useState } from 'react';\nexport default function App() {\n  const [message, setMessage] = useState(${JSON.stringify(message)});\n  useEffect(() => { ${request} }, []);\n  return <main><p>Created with StackForge</p><h1>${options.name}</h1><p>{message}</p></main>;\n}\n`;
  return {
    'frontend/package.json': json({
      name: `${options.name}-web`,
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: {
        dev: 'vite --host 127.0.0.1',
        build: 'vite build',
        preview: 'vite preview --host 127.0.0.1',
        test: 'vitest run'
      },
      dependencies: vue ? { vue: versions.vue } : { react: versions.react, 'react-dom': versions['react-dom'] },
      devDependencies: {
        vite: versions.vite,
        vitest: versions.vitest,
        typescript: versions.typescript,
        [vue ? '@vitejs/plugin-vue' : '@vitejs/plugin-react']:
          versions[vue ? '@vitejs/plugin-vue' : '@vitejs/plugin-react'],
        ...(!vue && { '@types/react': versions['@types/react'], '@types/react-dom': versions['@types/react-dom'] })
      }
    }),
    'frontend/index.html': `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${options.name}</title></head><body><div id="app"></div><script type="module" src="/src/main.${vue ? 'ts' : 'tsx'}"></script></body></html>\n`,
    'frontend/vite.config.ts': `import { defineConfig, loadEnv } from 'vite';\nimport ${vue ? 'vue' : 'react'} from '${vue ? '@vitejs/plugin-vue' : '@vitejs/plugin-react'}';\nexport default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, '.', 'STACKFORGE_');\n  return { plugins: [${vue ? 'vue' : 'react'}()], server: { port: Number(env.STACKFORGE_FRONTEND_PORT || 5173), strictPort: true${hasBackend ? ", proxy: { '/api': 'http://127.0.0.1:' + Number(env.STACKFORGE_BACKEND_PORT || 8080) }" : ''} } };\n});\n`,
    [`frontend/src/main.${vue ? 'ts' : 'tsx'}`]: vue
      ? `import { createApp } from 'vue';\nimport App from './App.vue';\nimport './style.css';\ncreateApp(App).mount('#app');\n`
      : `import { createRoot } from 'react-dom/client';\nimport App from './App';\nimport './style.css';\ncreateRoot(document.getElementById('app')!).render(<App />);\n`,
    [`frontend/src/App.${extension}`]: app,
    [`frontend/src/App.test.${vue ? 'ts' : 'tsx'}`]: `import { expect, test } from 'vitest';
${vue ? "import { createSSRApp } from 'vue';\nimport { renderToString } from 'vue/server-renderer';\nimport App from './App.vue';" : "import { renderToStaticMarkup } from 'react-dom/server';\nimport App from './App';"}

test('renders the project heading and initial status', async () => {
  const html = ${vue ? 'await renderToString(createSSRApp(App))' : 'renderToStaticMarkup(<App />)'};
  expect(html).toContain('<h1>${options.name}</h1>');
  expect(html).toContain(${JSON.stringify(message)});
});
`,
    'frontend/src/vite-env.d.ts': '/// <reference types="vite/client" />\n',
    'frontend/tsconfig.json': json({
      compilerOptions: {
        target: 'ES2022',
        lib: ['ES2022', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        jsx: 'react-jsx',
        strict: true,
        skipLibCheck: true,
        isolatedModules: true,
        noEmit: true
      },
      include: ['src', 'vite.config.ts']
    }),
    'frontend/src/style.css':
      'body{margin:0;background:#f5f8f9;color:#16262b;font-family:system-ui,sans-serif}main{max-width:720px;margin:15vh auto;padding:32px}h1{font-size:clamp(32px,6vw,64px);letter-spacing:-.04em;overflow-wrap:anywhere}p{line-height:1.7}::selection{background:#c5e3e9}\n',
    ...(options.starter === 'task-list' && taskListFrontend(options.name))
  };
}

function nodeDatabase(database) {
  if (!composeDatabase(database)) return;
  if (database === 'sqlserver')
    return {
      driver: 'mssql',
      types: '@types/mssql',
      source: "import sql from 'mssql';",
      pool: `new sql.ConnectionPool({
  server: '127.0.0.1',
  port: Number(process.env.DB_PORT || 1433),
  user: 'sa',
  password: process.env.DB_PASSWORD,
  database: 'app',
  connectionTimeout: 4000,
  requestTimeout: 3000,
  options: { encrypt: true, trustServerCertificate: true },
})`,
      check: pool => `(await ${pool}.connect()).request().query('SELECT 1')`,
      close: pool => `${pool}.close()`,
      onError: pool => `${pool}.on('error', () => console.error('An idle SQL Server connection failed.'));`
    };
  const mysql = database === 'mysql';
  const driver = mysql ? 'mysql2' : 'pg';
  const source = mysql ? "import mysql from 'mysql2/promise';" : "import pg from 'pg';";
  const factory = mysql ? 'mysql.createPool' : 'new pg.Pool';
  const pool = `${factory}({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || ${mysql ? 3306 : 5432}),
  user: process.env.DB_USER || 'app',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'app',
})`;
  return {
    driver,
    source,
    pool,
    ...(!mysql && { types: '@types/pg' }),
    check: pool => `${pool}.query('SELECT 1')`,
    close: pool => `${pool}.end()`
  };
}

export function nodeDatabasePackages(database) {
  const config = nodeDatabase(database);
  return config ? [config.driver, ...(config.types ? [config.types] : [])] : [];
}

const nodeSqliteSource = (tasks = false) => `import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

${tasks ? 'export ' : ''}const databasePath = fileURLToPath(new URL('../data/app.sqlite', import.meta.url));

${tasks ? 'export ' : ''}function withDatabase<T>(file: string, readOnly: boolean, operation: (database: DatabaseSync) => T) {
  const database = new DatabaseSync(file, { readOnly });
  try {
    database.exec('PRAGMA busy_timeout = 3000');
    return operation(database);
  } finally {
    database.close();
  }
}

export function initializeDatabase(file = databasePath) {
  mkdirSync(dirname(file), { recursive: true });
  withDatabase(file, false, database => database.exec('${
    tasks
      ? 'CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)))'
      : 'CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)'
  }'));
}

export function checkDatabase(file = databasePath) {
  withDatabase(file, true, database => database.prepare('SELECT COUNT(*) FROM ${tasks ? 'tasks' : 'notes'}').get());
}
`;

export function expressFiles(options, versions) {
  const db = options.database;
  const database = nodeDatabase(db);
  const sqlite = db === 'sqlite';
  const tasks = options.starter === 'task-list';
  const databaseCode = sqlite
    ? "import { checkDatabase } from './sqlite.js';\n"
    : database
      ? `${database.source}\nconst pool = ${database.pool};\n${database.onError ? database.onError('pool') + '\n' : ''}`
      : '';
  const node = sqlite ? 'node --experimental-sqlite' : 'node';
  return {
    'backend/package.json': json({
      name: `${options.name}-api`,
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: {
        dev: sqlite ? `${node} --watch --import tsx src/server.ts` : 'tsx watch src/server.ts',
        build: 'tsc -p tsconfig.json',
        start: `${node} dist/server.js`,
        test: `npm run build && ${node} --test test/health.test.mjs${tasks ? ' test/tasks.test.mjs' : ''}`
      },
      dependencies: {
        express: versions.express,
        ...(database && { [database.driver]: versions[database.driver] })
      },
      devDependencies: {
        typescript: versions.typescript,
        tsx: versions.tsx,
        '@types/node': versions['@types/node'],
        '@types/express': versions['@types/express'],
        ...(database?.types && { [database.types]: versions[database.types] })
      }
    }),
    'backend/tsconfig.json': json({
      compilerOptions: {
        target: 'ES2022',
        module: 'NodeNext',
        rootDir: 'src',
        outDir: 'dist',
        types: ['node'],
        strict: true,
        skipLibCheck: true,
        sourceMap: true
      },
      include: ['src/**/*.ts']
    }),
    ...(sqlite && { 'backend/src/sqlite.ts': nodeSqliteSource(tasks) }),
    ...(tasks && { 'backend/src/tasks.ts': taskListRoutes, 'backend/test/tasks.test.mjs': taskListApiTest }),
    'backend/src/app.ts': `import express from 'express';\n${databaseCode}${tasks ? "import { taskRouter } from './tasks.js';\n" : ''}\nexport const app = express();\napp.use(express.json());\n${tasks ? "app.use('/api/tasks', taskRouter());\n" : ''}app.get('/api/health', (_req, res) => res.json({ status: 'ok', message: 'Hello, ${options.name}! The frontend and backend are connected.' }));\n${db === 'none' ? '' : `app.get('/api/db', async (_req, res) => {\n  try { ${sqlite ? 'checkDatabase()' : 'await ' + database.check('pool')}; res.json({ status: 'ok', database: '${db}' }); }\n  catch { res.status(503).json({ status: 'unavailable', message: '${sqlite ? 'Check the SQLite file and its permissions.' : 'Check the database container and environment variables.'}' }); }\n});\n${database ? `export const closeDatabase = () => ${database.close('pool')};\n` : ''}`}`,
    'backend/src/server.ts': `import { app${database ? ', closeDatabase' : ''} } from './app.js';
${sqlite ? "import { initializeDatabase } from './sqlite.js';\n\ninitializeDatabase();\n" : ''}const port = Number(process.env.STACKFORGE_BACKEND_PORT || 8080);
const server = app.listen(port, '127.0.0.1', () => console.log('API: http://127.0.0.1:' + port + '/api/health'));
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const forceExit = setTimeout(() => process.exit(1), 5000);
  forceExit.unref();
  await new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeIdleConnections?.();
  });
  ${database ? 'try {\n    await closeDatabase();\n  } catch {}\n  ' : ''}clearTimeout(forceExit);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
`,
    'backend/test/health.test.mjs': apiHealthTest(
      options.name,
      `import { once } from 'node:events';
import { app${database ? ', closeDatabase' : ''} } from '../dist/app.js';`,
      `  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));${database ? '\n    await closeDatabase();' : ''}
  });
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;`,
      sqlite
    )
  };
}

function apiHealthTest(name, imports, setup, sqlite) {
  return `import assert from 'node:assert/strict';
import { test } from 'node:test';
${imports}${
    sqlite
      ? `
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkDatabase, initializeDatabase } from '../dist/sqlite.js';`
      : ''
  }

test('GET /api/health responds without a database connection', async t => {
${setup}
  const response = await fetch(url + '/api/health', { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', message: 'Hello, ${name}! The frontend and backend are connected.' });
});
${
  sqlite
    ? `
test('creates and queries an isolated SQLite database', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sqlite-tests-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'test.sqlite');
  initializeDatabase(file);
  checkDatabase(file);
});
`
    : ''
}
`;
}

export function nestFiles(options, versions) {
  const database = nodeDatabase(options.database);
  const sqlite = options.database === 'sqlite';
  const withDatabase = Boolean(database || sqlite);
  const node = sqlite ? 'node --experimental-sqlite' : 'node';
  const dependencies = ['@nestjs/common', '@nestjs/core', '@nestjs/platform-express', 'reflect-metadata', 'rxjs'];
  const devDependencies = ['@nestjs/cli', '@types/node', 'typescript'];
  if (database) dependencies.push(database.driver);
  if (database?.types) devDependencies.push(database.types);
  const resolved = names => Object.fromEntries(names.map(name => [name, versions[name]]));

  return {
    'backend/package.json': json({
      name: `${options.name}-api`,
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: {
        dev: sqlite ? `nest start --watch --exec "${node}"` : 'nest start --watch',
        build: 'nest build',
        start: `${node} dist/main.js`,
        test: `npm run build && ${node} --test test/health.test.mjs`
      },
      dependencies: resolved(dependencies),
      devDependencies: resolved(devDependencies)
    }),
    'backend/nest-cli.json': json({
      sourceRoot: 'src',
      compilerOptions: { tsConfigPath: 'tsconfig.json', deleteOutDir: true }
    }),
    'backend/test/health.test.mjs': apiHealthTest(
      options.name,
      `import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../dist/app.module.js';`,
      `  const app = await NestFactory.create(AppModule, { logger: false });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();`,
      sqlite
    ),
    'backend/tsconfig.json': json({
      compilerOptions: {
        target: 'ES2022',
        module: 'NodeNext',
        rootDir: 'src',
        outDir: 'dist',
        types: ['node'],
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        strict: true,
        skipLibCheck: true,
        sourceMap: true
      },
      include: ['src/**/*.ts']
    }),
    'backend/src/main.ts': `import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
${sqlite ? "import { initializeDatabase } from './sqlite.js';\n" : ''}

async function bootstrap() {
  ${sqlite ? 'initializeDatabase();\n  ' : ''}const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  const port = Number(process.env.STACKFORGE_BACKEND_PORT || 8080);
  await app.listen(port, '127.0.0.1');
  console.log('API: http://127.0.0.1:' + port + '/api/health');
}

void bootstrap();
`,
    'backend/src/app.module.ts': `import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';
${withDatabase ? "import { DatabaseService } from './database.service.js';\n" : ''}
@Module({
  controllers: [HealthController],${withDatabase ? '\n  providers: [DatabaseService],' : ''}
})
export class AppModule {}
`,
    'backend/src/health.controller.ts': `import { Controller, Get${withDatabase ? ', ServiceUnavailableException' : ''} } from '@nestjs/common';
${withDatabase ? "import { DatabaseService } from './database.service.js';\n" : ''}
@Controller('api')
export class HealthController {
${withDatabase ? '  constructor(private readonly database: DatabaseService) {}\n\n' : ''}  @Get('health')
  health() {
    return { status: 'ok', message: 'Hello, ${options.name}! The frontend and backend are connected.' };
  }${
    withDatabase
      ? `

  @Get('db')
  async databaseHealth() {
    try {
      await this.database.check();
      return { status: 'ok', database: '${options.database}' };
    } catch {
      throw new ServiceUnavailableException({
        status: 'unavailable',
        message: '${sqlite ? 'Check the SQLite file and its permissions.' : 'Check the database container and environment variables.'}',
      });
    }
  }`
      : ''
  }
}
`,
    ...(sqlite && {
      'backend/src/sqlite.ts': nodeSqliteSource(),
      'backend/src/database.service.ts': `import { Injectable } from '@nestjs/common';
import { checkDatabase } from './sqlite.js';

@Injectable()
export class DatabaseService {
  check() {
    checkDatabase();
  }
}
`
    }),
    ...(database && {
      'backend/src/database.service.ts': `import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
${database.source}

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly pool = ${database.pool.replaceAll('\n', '\n  ')};
${
  options.database === 'postgres' || database.onError
    ? `
  constructor() {
    ${database.onError?.('this.pool') ?? "this.pool.on('error', error => console.error('Idle database connection failed:', error.message));"}
  }
`
    : ''
}

  async check() {
    await ${database.check('this.pool')};
  }

  async onApplicationShutdown() {
    await ${database.close('this.pool')};
  }
}
`
    })
  };
}

export function generatedDatabaseEnvironment(options, password, rootPassword, namespace) {
  const mysql = options.database === 'mysql';
  const port = composeDatabase(options.database).port;
  const composeName = `${options.name.slice(0, 35)}-${namespace}`;
  if (options.database === 'sqlserver')
    return `COMPOSE_PROJECT_NAME=${composeName}\nDB_PORT=${port}\nDB_PASSWORD=Sf1!${password}\nSQL_SERVER_ACCEPT_EULA=Y\n`;
  return `COMPOSE_PROJECT_NAME=${composeName}\nDB_HOST=127.0.0.1\nDB_PORT=${port}\nDB_NAME=app\nDB_USER=app\nDB_PASSWORD=${password}\n${mysql ? `DB_ROOT_PASSWORD=${rootPassword}\n` : ''}`;
}

export function databaseFiles(options, password, rootPassword, databaseId) {
  const mysql = options.database === 'mysql';
  const port = composeDatabase(options.database).port;
  const env = generatedDatabaseEnvironment(options, password, rootPassword, databaseId);
  const volume = `\nvolumes:\n  db_data:\n    labels:\n      io.stackforge.database-id: "${databaseId}"\n`;
  if (options.database === 'sqlserver')
    return {
      '.env': env,
      '.env.example': `# COMPOSE_PROJECT_NAME=unique-local-project-name\nDB_PORT=${port}\nDB_PASSWORD=replace-with-a-strong-local-password\nSQL_SERVER_ACCEPT_EULA=N\n`,
      'compose.yaml': `services:
  db:
    image: ${sqlServerImage}
    environment:
      ACCEPT_EULA: \${SQL_SERVER_ACCEPT_EULA:?Review SQL Server Developer terms and set SQL_SERVER_ACCEPT_EULA to Y}
      MSSQL_PID: Developer
      MSSQL_SA_PASSWORD: \${DB_PASSWORD:?DB_PASSWORD required}
    ports:
      - "127.0.0.1:\${DB_PORT:-1433}:1433"
    volumes:
      - db_data:/var/opt/mssql
    healthcheck:
      test: ${JSON.stringify(['CMD-SHELL', sqlServerHealthcheck.replaceAll('$', () => '$$')])}
      interval: 5s
      timeout: 5s
      retries: 36${volume}`
    };
  return {
    '.env': env,
    '.env.example': `# COMPOSE_PROJECT_NAME=unique-local-project-name\nDB_HOST=127.0.0.1\nDB_PORT=${port}\nDB_NAME=app\nDB_USER=app\nDB_PASSWORD=replace-with-a-local-password\n${mysql ? 'DB_ROOT_PASSWORD=replace-with-a-root-password\n' : ''}`,
    'compose.yaml': mysql
      ? `services:\n  db:\n    image: mysql:8.4\n    command: ["--log-bin-trust-function-creators=ON"]\n    environment:\n      MYSQL_DATABASE: \${DB_NAME:?DB_NAME required}\n      MYSQL_USER: \${DB_USER:?DB_USER required}\n      MYSQL_PASSWORD: \${DB_PASSWORD:?DB_PASSWORD required}\n      MYSQL_ROOT_PASSWORD: \${DB_ROOT_PASSWORD:?DB_ROOT_PASSWORD required}\n    ports:\n      - "127.0.0.1:\${DB_PORT:-3306}:3306"\n    volumes:\n      - db_data:/var/lib/mysql\n    healthcheck:\n      test: ["CMD-SHELL", "MYSQL_PWD=$$MYSQL_ROOT_PASSWORD mysqladmin ping -h 127.0.0.1 -u root --silent"]\n      interval: 5s\n      timeout: 5s\n      retries: 30${volume}`
      : `services:\n  db:\n    image: postgres:17\n    environment:\n      POSTGRES_DB: \${DB_NAME:?DB_NAME required}\n      POSTGRES_USER: \${DB_USER:?DB_USER required}\n      POSTGRES_PASSWORD: \${DB_PASSWORD:?DB_PASSWORD required}\n    ports:\n      - "127.0.0.1:\${DB_PORT:-5432}:5432"\n    volumes:\n      - db_data:/var/lib/postgresql/data\n    healthcheck:\n      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U $$POSTGRES_USER -d $$POSTGRES_DB"]\n      interval: 5s\n      timeout: 5s\n      retries: 20${volume}`
  };
}

export function devScript(options, databaseId) {
  const npmNeeded = options.frontend !== 'none' || hasNodeBackend(options.backend);
  const sqlServer = options.database === 'sqlserver';
  const initializeSqlServer =
    sqlServer &&
    `SET NOCOUNT ON;
IF DB_ID(N'app') IS NULL BEGIN
    EXEC(N'CREATE DATABASE [app]');
    EXEC [app].sys.sp_addextendedproperty @name=N'StackForgeOwner', @value=N'${databaseId}';
END;
IF NOT EXISTS (SELECT 1 FROM [app].sys.extended_properties WHERE class=0 AND name=N'StackForgeOwner'
    AND CONVERT(nvarchar(32),value)=N'${databaseId}') THROW 51000,'The app database does not belong to this project.',1;
GO
`;
  return `import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const managedPorts = Object.fromEntries(['STACKFORGE_FRONTEND_PORT', 'STACKFORGE_BACKEND_PORT', 'STACKFORGE_DATABASE_PORT'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
if (existsSync(join(root, '.env'))) Object.assign(process.env, parseEnv(readFileSync(join(root, '.env'), 'utf8')), managedPorts);
if (process.env.STACKFORGE_DATABASE_PORT) process.env.DB_PORT = process.env.STACKFORGE_DATABASE_PORT;
${
  npmNeeded
    ? `const npmCli = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')].find(p => p?.endsWith('npm-cli.js') && existsSync(p));
if (!npmCli && process.platform === 'win32') throw new Error('Start with npm run dev, or install the official Node.js distribution including npm.');
const npmExecutable = npmCli ? process.execPath : 'npm';
const npmArgs = [...(npmCli ? [npmCli] : []), 'run', 'dev'];
`
    : ''
}const children = [];
let stopping = false;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  const pending = [];
  for (const child of children) {
    if (!child.pid) continue;
    if (child.exitCode === null && child.signalCode === null) {
      pending.push(new Promise(resolve => child.once('exit', resolve)));
    }
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      try { process.kill(-child.pid, 'SIGTERM'); } catch {}
    }
  }
  if (!pending.length) {
    process.exit(code);
    return;
  }
  const escalate = setTimeout(() => {
    if (process.platform !== 'win32') {
      for (const child of children) {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          try { process.kill(-child.pid, 'SIGKILL'); } catch {}
        }
      }
    }
    setTimeout(() => process.exit(code), 200).unref();
  }, 3000);
  escalate.unref();
  Promise.all(pending).then(() => {
    clearTimeout(escalate);
    process.exit(code);
  });
}

function launch(command, args, folder = root) {
  const child = spawn(command, args, { cwd: folder, env: process.env, stdio: 'inherit', windowsHide: true, detached: process.platform !== 'win32' });
  children.push(child);
  child.on('error', error => { console.error(error.message); stop(1); });
  child.on('exit', code => { if (!stopping) stop(code ?? 1); });
  return child;
}

process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
${
  composeDatabase(options.database)
    ? `function compose(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['compose', ...args], {
      cwd: root, stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit'], windowsHide: true
    });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error('Database startup failed. Ensure Docker Desktop is running, then check .env and ports.')));
    if (input) {
      child.stdin.on('error', reject);
      child.stdin.end(input);
    }
  });
}
console.log('Starting the database and waiting until it is ready…');
await compose(['up', '-d', '--wait']);
${
  sqlServer
    ? `await compose(['exec', '-T', 'db', 'sh', '-c', ${JSON.stringify(sqlServerQueryShell)}, 'stackforge', 'master'],
  ${JSON.stringify(initializeSqlServer)});
`
    : ''
}
`
    : ''
}${
    options.frontend === 'none'
      ? ''
      : `launch(npmExecutable, npmArgs, join(root, 'frontend'));
`
  }${
    hasNodeBackend(options.backend)
      ? `launch(npmExecutable, npmArgs, join(root, 'backend'));
`
      : options.backend === 'spring'
        ? `if (process.platform === 'win32') launch(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'mvnw.cmd spring-boot:run'], join(root, 'backend'));
else launch('./mvnw', ['spring-boot:run'], join(root, 'backend'));
`
        : options.backend === 'fastapi'
          ? `process.env.UV_PROJECT_ENVIRONMENT = '.venv';
const port = process.env.STACKFORGE_BACKEND_PORT || '8080';
launch('uv', ['run', '--no-sync', 'python', '-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', port, '--reload'], join(root, 'backend'));
`
          : options.backend === 'aspnet'
            ? `const port = process.env.STACKFORGE_BACKEND_PORT || '8080';
launch('dotnet', ['run', '--project', 'Api/Api.csproj', '--no-launch-profile', '--', '--urls', 'http://127.0.0.1:' + port], join(root, 'backend'));
`
            : ''
  }`;
}

export function generatedReadme(options) {
  const python = options.backend === 'fastapi';
  const dotnet = options.backend === 'aspnet';
  const frontend = options.frontend !== 'none';
  const containerDatabase = composeDatabase(options.database);
  const lines = [
    `# ${options.name}`,
    '',
    'Generated with [StackForge](https://github.com/kentsee02/stackforge).',
    '',
    `Stack: ${options.frontend} / ${options.backend} / ${options.database}. Resolved versions are recorded in package.json and stackforge.json; npm installation creates a package-lock.json.`,
    '',
    '## Requirements',
    '',
    '- Node.js 22.12 or later, including npm (Node.js 24 LTS recommended)',
    ...(options.backend === 'spring'
      ? ['- Java 21 or later; Maven Wrapper is included, so no global Maven installation is required']
      : []),
    ...(python ? ['- uv 0.10.8 or later. uv provisions Python 3.12 if needed.'] : []),
    ...(dotnet ? ['- .NET 10 SDK'] : []),
    ...(containerDatabase ? ['- Docker Desktop or Docker Engine with Compose v2'] : []),
    '',
    ...(options.database === 'sqlserver'
      ? [
          `- SQL Server 2022 Developer in Linux x64 containers. Review the [license terms](${sqlServerTerms}) before enabling the container.`,
          ''
        ]
      : []),
    ...(python && options.database === 'sqlserver'
      ? [
          '- On Linux or macOS, install the [system libraries required by mssql-python](https://learn.microsoft.com/en-us/sql/connect/python/mssql-python/installation#platform-specific-notes).',
          ''
        ]
      : []),
    '## Start developing',
    '',
    'Run these commands from the project root.',
    '',
    '```sh',
    ...((!python && !dotnet) || frontend ? ['npm install'] : []),
    ...(python ? ['uv --directory backend sync'] : []),
    ...(dotnet ? ['dotnet restore backend/StackForge.slnx'] : []),
    'npm run dev',
    '```',
    '',
    ...(containerDatabase
      ? [
          'The launcher reads .env, starts the database container, and waits for it to become ready. The first run downloads the database image.',
          ''
        ]
      : []),
    ...(options.database === 'sqlite'
      ? [
          'The API initializes the SQLite file at backend/data/app.sqlite on its first start. The file and its sidecars are ignored by Git.',
          ''
        ]
      : []),
    ...(options.starter === 'task-list'
      ? [
          'Open the frontend to add, edit, complete, and delete tasks. The app stores them in SQLite and exposes its JSON API at /api/tasks.',
          ''
        ]
      : []),
    ...(options.frontend !== 'none' ? ['- Frontend: http://127.0.0.1:5173'] : []),
    ...(options.backend !== 'none' ? ['- Health endpoint: http://127.0.0.1:8080/api/health'] : []),
    ...(python ? ['- Interactive API documentation: http://127.0.0.1:8080/docs'] : []),
    ...(dotnet ? ['- OpenAPI document: http://127.0.0.1:8080/openapi/v1.json'] : []),
    ...(options.database !== 'none' ? ['- Database check: http://127.0.0.1:8080/api/db'] : []),
    '',
    'Press Ctrl+C to stop the frontend and backend.' +
      (containerDatabase
        ? ' The database keeps running. Use npm run db:down to stop its container while retaining the data volume.'
        : ''),
    '',
    ...(containerDatabase
      ? [
          '## Local configuration',
          '',
          'Unique random passwords are stored in .env, which Git ignores. When sharing this project, copy .env.example to .env and set new passwords. Database ports bind only to the local loopback address. Change DB_PORT to avoid local port conflicts; the development launcher and backend use this configuration.',
          ''
        ]
      : []),
    ...(options.database === 'sqlserver'
      ? [
          'After accepting the SQL Server Developer terms, set SQL_SERVER_ACCEPT_EULA=Y in a new local .env. The launcher initializes the app database in the verified local container. This development starter uses the container administrator for its loopback connection.',
          ''
        ]
      : []),
    '## Structure',
    '',
    ...(options.frontend !== 'none' ? ['- frontend/: Vite and TypeScript frontend'] : []),
    ...(options.backend !== 'none' ? ['- backend/: Backend service'] : []),
    ...(containerDatabase ? ['- compose.yaml: Database service and persistent data volume'] : []),
    '- scripts/dev.mjs: Cross-platform development launcher',
    '- stackforge.json: Generator options and resolved versions',
    '',
    '## Next steps',
    '',
    ...(hasNodeBackend(options.backend)
      ? [
          `Run npm run build to build the ${options.backend === 'nestjs' ? 'NestJS' : 'Express'} backend${options.frontend === 'none' ? '' : ' and the frontend'}.`,
          ''
        ]
      : options.frontend !== 'none'
        ? ['Run npm run build to check the frontend production build.', '']
        : []),
    ...(options.frontend !== 'none' || hasNodeBackend(options.backend)
      ? [
          `Run npm test in the project root to test the JavaScript and TypeScript workspaces. ${hasNodeBackend(options.backend) && options.database === 'sqlite' ? 'The backend tests use a temporary SQLite file.' : 'These tests run without a database.'}`,
          ''
        ]
      : []),
    ...(options.backend === 'spring'
      ? [
          `Run ./mvnw test in backend/ (mvnw.cmd test on Windows) to test the backend.${options.database === 'sqlite' ? ' The tests use a temporary SQLite file.' : ''}`,
          ''
        ]
      : []),
    ...(python
      ? [
          `Run npm test to test the FastAPI HTTP endpoints. ${options.database === 'sqlite' ? 'The tests use a temporary SQLite file.' : 'The tests run without a database.'} Dependencies are locked in backend/uv.lock when uv sync finishes.`,
          ''
        ]
      : []),
    ...(dotnet
      ? [
          `Run npm run build or npm test to build the .NET solution and run its HTTP tests. ${options.database === 'sqlite' ? 'The tests use a temporary SQLite file.' : 'The tests run without a database.'} NuGet records resolved packages in the generated lockfiles.`,
          ''
        ]
      : []),
    'This is a development starter. Add business logic, authentication, and deployment configuration for your project.',
    ''
  ];
  return lines.join('\n');
}
