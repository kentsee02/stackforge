import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { portAvailable } from '../platform/ports.mjs';
import { composeDatabase, hasNodeBackend, validateOptions } from './catalog.mjs';
import { run, npm as runNpm, throwIfCancelled } from '../platform/process.mjs';
import { gitIdentity, githubAccount } from '../platform/git.mjs';
import { meetsToolMinimum } from '../platform/tool-versions.mjs';

const help = {
  node: 'https://nodejs.org/en/download',
  git: 'https://git-scm.com/downloads',
  java: 'https://adoptium.net/temurin/releases/?version=21',
  docker: 'https://docs.docker.com/desktop/',
  uv: 'https://docs.astral.sh/uv/getting-started/installation/',
  dotnet: 'https://dotnet.microsoft.com/download/dotnet/10.0',
  github: 'https://cli.github.com/'
};

export async function checkEnvironment(input, services = {}) {
  const options = validateOptions(input);
  const signal = services.signal;
  throwIfCancelled(signal);
  const command = (name, args, config = {}) => (services.run ?? run)(name, args, { ...config, signal });
  const npm = (args, config = {}) => (services.npm ?? runNpm)(args, { ...config, signal });
  const fetchImpl = services.fetchImpl ?? fetch;
  const probePort = services.portAvailable ?? portAvailable;
  const checks = [];
  const add = (id, label, status, detail, fix = '', url) =>
    checks.push({ id, label, status, detail, fix, ...(url && { url }) });
  async function executable(id, label, task, required, fix, minimum = id) {
    try {
      const output = (await task()).trim();
      if (!meetsToolMinimum(minimum, output)) throw new Error('The version does not meet requirements');
      add(id, label, 'ok', output.split(/\r?\n/).find(Boolean)?.slice(0, 180) || 'Available');
    } catch {
      add(
        id,
        label,
        required ? 'error' : 'warning',
        'Not installed, unsupported version, or currently unavailable',
        fix,
        help[id]
      );
    }
  }
  const tasks = [];
  add(
    'node',
    'Node.js',
    meetsToolMinimum('node', services.nodeVersion ?? process.versions.node) ? 'ok' : 'error',
    services.nodeVersion ?? process.version,
    'Install Node.js 22.12 or later; Node.js 24 LTS is recommended.',
    help.node
  );
  const usesNpm = options.frontend !== 'none' || hasNodeBackend(options.backend);
  const database = composeDatabase(options.database);
  if (usesNpm)
    tasks.push(
      executable(
        'npm',
        'npm',
        () => npm(['--version'], { timeout: 8000 }),
        options.install,
        'Reinstall the official Node.js distribution, including npm.'
      )
    );
  if (options.backend === 'spring')
    tasks.push(
      executable(
        'java',
        'Java JDK 21+',
        () => command('javac', ['-version'], { timeout: 8000 }),
        options.install,
        'Install JDK 21 or later. Set JAVA_HOME and add the JDK bin directory to PATH.'
      )
    );
  if (options.backend === 'fastapi')
    tasks.push(
      executable(
        'uv',
        'uv 0.10.8+',
        () => command('uv', ['--version'], { timeout: 8000 }),
        options.install,
        'Install uv 0.10.8 or later and add it to PATH.'
      )
    );
  if (options.backend === 'aspnet')
    tasks.push(
      executable(
        'dotnet',
        '.NET 10 SDK',
        async () => {
          const output = await command('dotnet', ['--list-sdks'], { timeout: 8000 });
          const sdk = output.split(/\r?\n/).find(line => /^10\.\d+\.\d+\s/.test(line));
          if (!sdk) throw new Error('No .NET 10 SDK');
          return sdk.split(' ')[0];
        },
        options.install,
        'Install the .NET 10 SDK and add dotnet to PATH.'
      )
    );
  if (options.database === 'sqlserver' && !options.acceptSqlServerTerms) {
    add(
      'sqlserver-terms',
      'SQL Server Developer license',
      'error',
      'Accept the SQL Server Developer license terms.'
    );
  }
  if (options.git)
    tasks.push(
      executable(
        'git',
        'Git 2.28+',
        () => command('git', ['--version'], { timeout: 8000 }),
        true,
        'Install Git 2.28 or later and restart this tool. Local initialization does not require sign-in.'
      )
    );
  if (options.commit)
    tasks.push(
      (async () => {
        const identity = await gitIdentity(options, command);
        add(
          'identity',
          'Git commit identity',
          identity.name && identity.email ? 'ok' : 'error',
          identity.name && identity.email
            ? `${identity.name} <${identity.email}>`
            : 'Author name or email is missing',
          'Enter a name and email in Git options (new project only), or disable the first commit.'
        );
      })()
    );
  if (database) {
    tasks.push(
      executable(
        'docker',
        'Docker Compose v2',
        () => command('docker', ['compose', 'version', '--short'], { timeout: 8000 }),
        false,
        'Install Docker Desktop or Compose v2. Database configuration can still be generated first.',
        'docker-compose'
      )
    );
    tasks.push(
      (async () => {
        try {
          const version = await command('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 8000 });
          add('docker-engine', 'Docker engine', 'ok', version.trim());
        } catch {
          add(
            'docker-engine',
            'Docker engine',
            'warning',
            'Not running or not accessible',
            'Start Docker Desktop before running npm run dev in the generated project.',
            help.docker
          );
        }
      })()
    );
  }
  const urls = [
    ...(usesNpm ? [['npm-network', 'npm registry', 'https://registry.npmjs.org/vite/latest']] : []),
    ...(options.backend === 'fastapi' && options.install
      ? [['pypi-network', 'PyPI package registry', 'https://pypi.org/simple/fastapi/']]
      : []),
    ...(options.backend === 'aspnet' && options.install
      ? [['nuget-network', 'NuGet package registry', 'https://api.nuget.org/v3/index.json']]
      : []),
    ...(options.backend === 'spring'
      ? [
          ['spring-network', 'Spring Initializr', 'https://start.spring.io/metadata/client'],
          ...(options.install
            ? [
                [
                  'maven-network',
                  'Maven Central',
                  'https://repo.maven.apache.org/maven2/org/springframework/boot/spring-boot-starter-parent/maven-metadata.xml'
                ]
              ]
            : [])
        ]
      : [])
  ];
  for (const [id, label, url] of urls)
    tasks.push(
      (async () => {
        try {
          const response = await fetchImpl(url, {
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000)
          });
          await response.body?.cancel();
          if (!response.ok) throw new Error();
          add(id, label, 'ok', 'Connection successful');
        } catch {
          add(
            id,
            label,
            'error',
            'Cannot connect to the download source',
            'Check your network, proxy, and firewall, then select Check again.'
          );
        }
      })()
    );
  for (const [port, label] of [
    ...(options.frontend !== 'none' ? [[5173, 'Frontend port 5173']] : []),
    ...(options.backend !== 'none' ? [[8080, 'Backend port 8080']] : []),
    ...(database ? [[database.port, 'Database port']] : [])
  ])
    tasks.push(
      (async () => {
        const available = await probePort(port);
        add(
          `port-${port}`,
          label,
          available ? 'ok' : 'warning',
          available ? `${port} is available` : `${port} is in use or cannot be bound`,
          'Stop services using these ports before starting. Change DB_PORT in the generated .env for the database.'
        );
      })()
    );
  tasks.push(
    (async () => {
      try {
        if (!isAbsolute(options.parentDir)) throw new Error('The destination must be an absolute path.');
        let existing = resolve(options.parentDir);
        while (true) {
          try {
            const item = await stat(existing);
            if (!item.isDirectory()) throw new Error('The destination is not a directory.');
            await access(existing, constants.W_OK);
            break;
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            const next = dirname(existing);
            if (next === existing) throw error;
            existing = next;
          }
        }
        try {
          await stat(resolve(options.parentDir, options.name));
          add(
            'destination',
            'Destination',
            'error',
            'The project directory already exists',
            'Choose another project name or destination. Existing files will not be overwritten.'
          );
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          add('destination', 'Destination', 'ok', 'A new directory can be created');
        }
      } catch (error) {
        add('destination', 'Destination', 'error', error.message, 'Choose a writable absolute path.');
      }
    })()
  );
  if (options.publish)
    tasks.push(
      (async () => {
        try {
          await command('gh', ['--version'], { timeout: 8000 });
          const account = await githubAccount(command);
          add('github', 'GitHub authentication', 'ok', `Current account: ${account}`);
          try {
            await command(
              'gh',
              ['api', '--hostname', 'github.com', `repos/${account}/${options.repoName}`, '--jq', '.id'],
              { timeout: 15000 }
            );
            add(
              'repo-name',
              'GitHub repository name',
              'error',
              `${account}/${options.repoName} already exists`,
              'Choose another name. This tool creates new repositories and does not push to existing ones.'
            );
          } catch (error) {
            if (/HTTP 404/.test(error.message))
              add('repo-name', 'GitHub repository name', 'ok', `${account}/${options.repoName} is available`);
            else
              add(
                'repo-name',
                'GitHub repository name',
                'error',
                'Cannot verify repository name availability',
                'Check GitHub authentication, permissions, and your network, then retry.'
              );
          }
        } catch {
          add(
            'github',
            'GitHub authentication',
            'error',
            'GitHub CLI is not installed or not signed in',
            'Install gh, run gh auth login --hostname github.com, then check again.',
            help.github
          );
        }
      })()
    );
  await Promise.all(tasks);
  throwIfCancelled(signal);
  const priority = { error: 0, warning: 1, ok: 2 };
  checks.sort((a, b) => priority[a.status] - priority[b.status] || a.id.localeCompare(b.id));
  return { canCreate: !checks.some(item => item.status === 'error'), checks, checkedAt: new Date().toISOString() };
}
