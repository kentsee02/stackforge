import { mkdir, writeFile, mkdtemp, rename, rm, access, chmod, open, readFile, lstat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import metadata from '../../package.json' with { type: 'json' };
import { composeDatabase, hasNodeBackend, validateOptions } from './catalog.mjs';
import { extractZip } from './zip.mjs';
import {
  installMavenDependencies,
  installNodeDependencies,
  installUvDependencies,
  npm,
  restoreDotnetDependencies,
  run,
  throwIfCancelled
} from '../platform/process.mjs';
import { initializeGit, publishProject } from '../platform/git.mjs';
import { createSteps, verifyStaging, wasPromoted, writeOwnedFiles } from './checkpoint.mjs';
import { assertDirectoryIdentity, directoryIdentity, sameDirectory } from '../platform/project-identity.mjs';
import {
  json,
  frontendFiles,
  expressFiles,
  nestFiles,
  nodeDatabasePackages,
  databaseFiles,
  devScript,
  generatedReadme
} from './templates.mjs';
import { fastapiFiles } from './fastapi-template.mjs';
import { aspnetFiles } from './aspnet-template.mjs';
import { springSqliteFiles, sqliteJdbcVersion } from './spring-sqlite-template.mjs';

const promotedProjectChanged = 'The created project location or identity changed. Recovery stopped.';

/**
 * @param {string} url
 * @param {{ fetchImpl?: typeof fetch, binary?: boolean, signal?: AbortSignal }} [options]
 */
export async function download(url, { fetchImpl = fetch, binary = false, signal } = {}) {
  let response;
  for (let attempt = 1; attempt <= 3; attempt++) {
    throwIfCancelled(signal);
    const timeout = AbortSignal.timeout(45_000);
    response = await fetchImpl(url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        Accept: binary ? 'application/zip' : 'application/json',
        'User-Agent': `StackForge/${metadata.version}`
      }
    });
    if (response.ok) break;
    await response.body?.cancel().catch(() => {});
    if (attempt === 3 || ![500, 502, 503, 504].includes(response.status))
      throw new Error(`Download failed (HTTP ${response.status}): ${new URL(url).hostname}`);
    await delay(500 * attempt, undefined, { signal });
  }
  if (binary) {
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 12 * 1024 * 1024) throw new Error('The download exceeds the 12 MB limit.');
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return Buffer.concat(chunks);
  }
  return response.json();
}

export async function generateProject(
  input,
  report = /** @type {(event: { type: string, message: string, progress?: number }) => void} */ (() => {}),
  services = {}
) {
  const options = validateOptions(input);
  const nodeBackend = hasNodeBackend(options.backend);
  const python = options.backend === 'fastapi';
  const dotnet = options.backend === 'aspnet';
  const containerDatabase = composeDatabase(options.database);
  if (options.database === 'sqlserver' && !options.acceptSqlServerTerms)
    throw new Error('Accept the SQL Server Developer license terms.');
  const nest = options.backend === 'nestjs';
  const signal = services.signal;
  throwIfCancelled(signal);
  if (!isAbsolute(options.parentDir)) throw new Error('Use an absolute path for the destination directory.');
  const target = resolve(options.parentDir, options.name);
  const checkpoint = services.checkpoint ?? {};
  if (checkpoint.options && JSON.stringify(checkpoint.options) !== JSON.stringify(options))
    throw new Error('Configuration cannot be changed when resuming. Start a new task.');
  checkpoint.options = options;
  const save = async () => services.onCheckpoint?.(checkpoint);
  const command = (name, args, config = {}) => (services.run ?? run)(name, args, { ...config, signal });
  const install = (args, config = {}) => (services.npm ?? npm)(args, { ...config, signal });
  const log = text => report({ type: 'log', message: text });
  const step = (message, progress) => report({ type: 'step', message, progress });
  const steps = createSteps(checkpoint, report, save, signal);
  const put = (root, files) => writeOwnedFiles(root, files, signal);
  if (!checkpoint.promoted && (await wasPromoted(target, checkpoint.owner))) {
    checkpoint.promoted = true;
    await save();
  }
  if (checkpoint.promoted) {
    const info = await lstat(target, { bigint: true });
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      (checkpoint.folderIdentity && !sameDirectory(info, checkpoint.folderIdentity))
    )
      throw new Error(promotedProjectChanged);
    const manifest = JSON.parse(await readFile(join(target, 'stackforge.json'), 'utf8'));
    if (manifest.generator !== 'StackForge' || manifest.options?.name !== options.name)
      throw new Error(promotedProjectChanged);
  }
  if (!checkpoint.promoted) {
    try {
      await access(target);
      throw new Error('The destination directory already exists. Choose another project name.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (options.git) await command('git', ['--version']);
    if (checkpoint.staging)
      await verifyStaging(checkpoint.staging, options, checkpoint.owner, checkpoint.folderIdentity);
    else {
      await mkdir(options.parentDir, { recursive: true });
      checkpoint.staging = await mkdtemp(join(options.parentDir, '.stackforge-'));
      checkpoint.folderIdentity = directoryIdentity(await lstat(checkpoint.staging, { bigint: true }));
      checkpoint.owner = randomBytes(24).toString('hex');
      await writeFile(join(checkpoint.staging, '.stackforge-owner'), checkpoint.owner, { mode: 0o600 });
      await save();
    }
  }
  const staging = checkpoint.staging;
  const versions = (checkpoint.versions ??= {});
  const frontPackages =
    options.frontend === 'none'
      ? []
      : [
          'vite',
          'vitest',
          'typescript',
          ...(options.frontend === 'vue'
            ? ['vue', '@vitejs/plugin-vue']
            : ['react', 'react-dom', '@vitejs/plugin-react', '@types/react', '@types/react-dom'])
        ];
  const backendPackages = nodeBackend
    ? [
        'typescript',
        '@types/node',
        ...(nest
          ? ['@nestjs/core', '@nestjs/cli', 'reflect-metadata', 'rxjs']
          : ['express', '@types/express', 'tsx']),
        ...nodeDatabasePackages(options.database)
      ]
    : [];
  const resolveVersions = async packages => {
    const fetched = await Promise.allSettled(
      [...new Set(packages)]
        .filter(name => !versions[name])
        .map(async name => {
          const metadata = await download(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, {
            ...services,
            signal
          });
          if (
            typeof metadata.version !== 'string' ||
            !/^\d+\.\d+\.\d+([+-][a-zA-Z0-9.-]+)?$/.test(metadata.version)
          )
            throw new Error(`Cannot resolve the version of ${name}.`);
          versions[name] = metadata.version;
          await save();
        })
    );
    const failure = fetched.find(item => item.status === 'rejected');
    if (failure) throw failure.reason;
  };
  try {
    if (!checkpoint.promoted) {
      await steps('versions', 'Resolving stack and dependency versions', 8, async () => {
        // Nest requires a compiler that emits decorator metadata.
        if (nest) versions.typescript ??= '6.0.3';
        await resolveVersions([...frontPackages, ...backendPackages]);
        if (nest) {
          versions['@nestjs/common'] = versions['@nestjs/core'];
          versions['@nestjs/platform-express'] = versions['@nestjs/core'];
        }
      });
      if (options.frontend !== 'none')
        await steps('frontend', 'Generating the TypeScript frontend and API proxy', 22, async () => {
          await resolveVersions(frontPackages);
          await put(staging, frontendFiles(options, versions));
          checkpoint.configurableFrontend = true;
        });
      await steps('backend', 'Generating the backend and connection configuration', 35, async () => {
        await resolveVersions(backendPackages);
        if (options.backend === 'spring') {
          let boot = versions.springBoot;
          if (!boot) {
            const metadata = await download('https://start.spring.io/metadata/client', services);
            const stable = metadata.bootVersion?.values?.filter(version =>
              /^\d+\.\d+\.\d+(\.RELEASE)?$/.test(version.id)
            );
            // Some Initializr instances still advertise modern releases with a legacy
            // .RELEASE suffix. Maven Central uses plain versions for Boot 3 and 4.
            const advertised = stable?.find(v => v.id === metadata.bootVersion.default)?.id ?? stable?.[0]?.id;
            boot =
              advertised && Number(advertised.split('.')[0]) >= 3
                ? advertised.replace(/\.RELEASE$/, '')
                : advertised;
            if (!boot || !metadata.javaVersion?.values?.some(version => version.id === '21'))
              throw new Error('Spring Initializr is not offering a stable release with Java 21. Try again later.');
            versions.springBoot = boot;
            await save();
          }
          const packageName = options.groupId + '.app';
          const sqlite = options.database === 'sqlite';
          const javaDriver = { mysql: 'mysql', postgres: 'postgresql', sqlserver: 'sqlserver' }[options.database];
          const dependencies = [
            'web',
            ...(options.database !== 'none' ? ['jdbc'] : []),
            ...(javaDriver ? [javaDriver] : [])
          ];
          const query = new URLSearchParams({
            type: 'maven-project',
            language: 'java',
            bootVersion: boot,
            javaVersion: '21',
            groupId: options.groupId,
            artifactId: `${options.name}-api`,
            name: 'Application',
            packageName,
            packaging: 'jar',
            dependencies: dependencies.join(',')
          });
          const cachePath = join(staging, '.stackforge-cache/spring.zip');
          let zip;
          try {
            zip = await readFile(cachePath);
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            zip = await download(`https://start.spring.io/starter.zip?${query}`, { ...services, binary: true });
            await mkdir(dirname(cachePath), { recursive: true });
            await writeFile(cachePath, zip);
          }
          try {
            await extractZip(zip, join(staging, 'backend'));
          } catch (error) {
            await rm(cachePath, { force: true });
            throw error;
          }
          await chmod(join(staging, 'backend/mvnw'), 0o755);
          if (options.database !== 'none') {
            const pomPath = join(staging, 'backend/pom.xml');
            const pom = await readFile(pomPath, 'utf8');
            if (!pom.includes('</dependencies>'))
              throw new Error('The Spring project Maven configuration is incomplete.');
            const dependency = sqlite
              ? `<groupId>org.xerial</groupId>\n\t\t<artifactId>sqlite-jdbc</artifactId>\n\t\t<version>${sqliteJdbcVersion}</version>`
              : '<groupId>com.h2database</groupId>\n\t\t<artifactId>h2</artifactId>\n\t\t<scope>test</scope>';
            await writeFile(
              pomPath,
              pom.replace(
                '</dependencies>',
                `\t<dependency>\n\t\t${dependency}\n\t</dependency>\n\t</dependencies>`
              )
            );
            if (sqlite) {
              versions.sqliteJdbc = sqliteJdbcVersion;
              await save();
              await put(staging, springSqliteFiles(packageName));
            } else
              await put(staging, {
                'backend/src/test/resources/application.properties':
                  'spring.datasource.url=jdbc:h2:mem:stackforge_test;DB_CLOSE_DELAY=-1\nspring.datasource.username=sa\nspring.datasource.password=\n'
              });
          }
          let properties =
            'spring.application.name=' +
            options.name +
            '\nserver.address=127.0.0.1\nserver.port=${STACKFORGE_BACKEND_PORT:8080}\n';
          if (sqlite) {
            properties += 'spring.datasource.url=jdbc:sqlite:data/app.sqlite\n';
          } else if (options.database === 'sqlserver') {
            properties +=
              'spring.datasource.url=jdbc:sqlserver://127.0.0.1:${DB_PORT:1433};databaseName=app;encrypt=true;trustServerCertificate=true;loginTimeout=3;socketTimeout=5000\nspring.datasource.username=sa\nspring.datasource.password=${DB_PASSWORD}\nspring.datasource.hikari.connection-timeout=5000\n';
          } else if (javaDriver) {
            properties +=
              'spring.datasource.url=jdbc:' +
              javaDriver +
              '://${DB_HOST:127.0.0.1}:${DB_PORT:' +
              containerDatabase.port +
              '}/${DB_NAME:app}\nspring.datasource.username=${DB_USER:app}\nspring.datasource.password=${DB_PASSWORD}\n';
          }
          const path = 'backend/src/main/java/' + packageName.replaceAll('.', '/') + '/HealthController.java';
          await put(staging, {
            'backend/src/main/resources/application.properties': properties,
            [path]: `package ${packageName};\n\nimport java.util.Map;\nimport org.springframework.web.bind.annotation.GetMapping;\nimport org.springframework.web.bind.annotation.RestController;\n${options.database === 'none' ? '' : 'import org.springframework.jdbc.core.JdbcTemplate;\nimport org.springframework.http.ResponseEntity;\n'}\n@RestController\npublic class HealthController {\n${options.database === 'none' ? '' : '    private final JdbcTemplate jdbc;\n    public HealthController(JdbcTemplate jdbc) { this.jdbc = jdbc; }\n'}    @GetMapping("/api/health")\n    public Map<String, String> health() { return Map.of("status", "ok", "message", "Hello, ${options.name}! The frontend and backend are connected."); }\n${options.database === 'none' ? '' : `    @GetMapping("/api/db")\n    public ResponseEntity<Map<String, String>> database() {\n        try { jdbc.queryForObject("${sqlite ? 'SELECT COUNT(*) FROM notes' : 'SELECT 1'}", Integer.class); return ResponseEntity.ok(Map.of("status", "ok", "database", "${options.database}")); }\n        catch (Exception ex) { return ResponseEntity.status(503).body(Map.of("status", "unavailable")); }\n    }\n`}}\n`
          });
        } else if (options.backend === 'express') await put(staging, expressFiles(options, versions));
        else if (nest) await put(staging, nestFiles(options, versions));
        else if (python) await put(staging, fastapiFiles(options));
        else if (dotnet) await put(staging, aspnetFiles(options));
        checkpoint.configurableBackend = true;
      });
      await steps(
        'files',
        'Generating environment files, development scripts, and documentation',
        52,
        async () => {
          const databaseId = containerDatabase && randomBytes(12).toString('hex');
          if (databaseId)
            await put(
              staging,
              databaseFiles(options, randomBytes(24).toString('hex'), randomBytes(24).toString('hex'), databaseId)
            );
          const workspaces = [
            ...(options.frontend !== 'none' ? ['frontend'] : []),
            ...(nodeBackend ? ['backend'] : [])
          ];
          const checks = {};
          if (workspaces.length) {
            checks.build =
              'npm run build --if-present ' + workspaces.map(workspace => '--workspace ' + workspace).join(' ');
            checks.test = 'npm run test --workspaces --if-present';
          }
          if (python) {
            const uv = 'uv --directory backend run --no-sync python -m ';
            checks.build = [checks.build, uv + 'compileall -q app'].filter(Boolean).join(' && ');
            checks.test = [checks.test, uv + 'unittest discover -s tests'].filter(Boolean).join(' && ');
          }
          if (dotnet) {
            checks.build = [checks.build, 'dotnet build backend/StackForge.slnx'].filter(Boolean).join(' && ');
            checks.test = [checks.test, 'dotnet test backend/StackForge.slnx'].filter(Boolean).join(' && ');
          }
          const configurablePorts =
            (options.frontend === 'none' || checkpoint.configurableFrontend) &&
            (options.backend === 'none' || checkpoint.configurableBackend);
          await put(staging, {
            'package.json': json({
              name: options.name,
              private: true,
              version: '0.1.0',
              type: 'module',
              engines: { node: '>=22.12.0' },
              ...(workspaces.length > 0 && { workspaces }),
              scripts: {
                dev: 'node scripts/dev.mjs',
                ...checks,
                ...(containerDatabase && {
                  'db:up': 'docker compose up -d --wait',
                  'db:down': 'docker compose down'
                })
              }
            }),
            '.gitignore':
              'node_modules/\ndist/\ntarget/\n.env\n.env.*\n!.env.example\n.stackforge-owner\n.stackforge-cache/\n*.log\n.idea/\n.vscode/\n.DS_Store\n' +
              (python ? '.venv/\n__pycache__/\n' : '') +
              (options.database === 'sqlite' ? '/backend/data/*.sqlite\n/backend/data/*.sqlite-*\n' : '') +
              (dotnet ? '/backend/**/bin/\n/backend/**/obj/\n/backend/**/TestResults/\n' : ''),
            'scripts/dev.mjs': devScript(options, databaseId),
            'README.md': generatedReadme(options),
            'stackforge.json': json({
              generator: 'StackForge',
              generatorVersion: metadata.version,
              ...(configurablePorts && { portConfig: 1 }),
              databaseId,
              createdAt: new Date().toISOString(),
              options: { ...options, parentDir: undefined },
              versions
            })
          });
        }
      );
      if (options.install) {
        if (options.frontend !== 'none' || nodeBackend)
          await steps('npm', 'Installing npm dependencies (cancellable and resumable)', 64, () =>
            installNodeDependencies({ cwd: staging, log }, install)
          );
        if (python)
          await steps('uv', 'Installing Python dependencies with uv', 78, () =>
            installUvDependencies({ cwd: join(staging, 'backend'), log }, command)
          );
        if (dotnet)
          await steps('dotnet', 'Restoring .NET dependencies with NuGet', 78, () =>
            restoreDotnetDependencies({ cwd: join(staging, 'backend'), log }, command)
          );
        if (options.backend === 'spring') {
          await steps('maven', 'Downloading Java dependencies with Maven Wrapper', 78, () =>
            installMavenDependencies({ cwd: join(staging, 'backend'), log }, command)
          );
        }
      }
      if (options.git) {
        await steps(
          'git',
          options.commit
            ? 'Initializing Git and creating the first commit'
            : 'Initializing Git locally (no sign-in needed)',
          94,
          () => initializeGit(staging, options, command, log)
        );
      }
      throwIfCancelled(signal);
      // rename into place only after success; never merge into an existing folder.
      const lockPath = join(options.parentDir, `.${options.name}.stackforge.lock`);
      const lock = await open(lockPath, 'wx').catch(() => {
        throw new Error('A project with this name is being created. Wait and retry.');
      });
      try {
        try {
          await access(target);
          throw new Error('The destination directory already exists. Choose another project name.');
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        await verifyStaging(staging, options, checkpoint.owner, checkpoint.folderIdentity);
        await rename(staging, target);
        checkpoint.promoted = true;
        await save();
      } finally {
        await lock.close();
        await rm(lockPath, { force: true });
      }
    }
    await rm(join(target, '.stackforge-owner'), { force: true });
    await rm(join(target, '.stackforge-cache'), { recursive: true, force: true });
    const backendSetup = python
      ? 'uv --directory backend sync'
      : dotnet
        ? 'dotnet restore backend/StackForge.slnx'
        : undefined;
    const setup = backendSetup
      ? [...(options.frontend !== 'none' ? ['npm install'] : []), backendSetup]
      : ['npm install'];
    const result = (checkpoint.result ??= {
      path: target,
      name: options.name,
      versions,
      installed: options.install,
      git: options.git,
      committed: options.commit,
      commands: [...(!options.install ? setup : []), 'npm run dev']
    });
    await save();
    throwIfCancelled(signal);
    if (options.publish && result.remote?.status !== 'published') {
      const verifyProject = () =>
        assertDirectoryIdentity(target, checkpoint.folderIdentity, promotedProjectChanged);
      try {
        result.remote = await publishProject(target, options, report, command, verifyProject);
      } catch (error) {
        throwIfCancelled(signal);
        result.remote = { status: 'failed', error: error.message };
        log('GitHub publishing is incomplete. The local project is preserved.\n' + error.message);
      }
    }
    await save();
    step(
      result.remote?.status === 'failed'
        ? 'Local project created. GitHub publishing is incomplete.'
        : 'Project has been created',
      100
    );
    return result;
  } catch (error) {
    if (!services.checkpoint && !checkpoint.promoted && staging) {
      const owned = await verifyStaging(staging, options, checkpoint.owner, checkpoint.folderIdentity).then(
        () => true,
        () => false
      );
      if (owned) await rm(staging, { recursive: true, force: true });
    }
    await save();
    throwIfCancelled(signal);
    throw error;
  }
}
