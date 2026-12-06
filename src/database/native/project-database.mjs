import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, realpath, rename, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { databasePortOpen } from '../adapters/local.mjs';
import { developmentConnections, developmentOptions, writeDevelopmentConnection } from '../development-setup.mjs';
import { databaseKey } from '../discovery.mjs';
import { portAvailable } from '../../platform/ports.mjs';
import { run, throwIfCancelled } from '../../platform/process.mjs';
import { assertDirectoryIdentity, directoryIdentity } from '../../platform/project-identity.mjs';
import { projectPathKey } from '../../platform/paths.mjs';
import { resolveStartup } from '../../workspace/service-directories.mjs';
import { restrictNativeDirectory, withNativeBootstrapFile } from './bootstrap-file.mjs';
import {
  nativeCatalogName,
  nativeHost,
  nativeIdentityChanged,
  nativeMysql,
  nativePostgres,
  nativeUser
} from './engine.mjs';
import { launchNativeDatabase } from './launch.mjs';
import { findNativeDatabaseTools, nativeDatabaseEnvironment, nativeVersionFamily } from './toolchain.mjs';

const engines = { postgres: nativePostgres, mysql: nativeMysql };
const stale = 'The native database plan changed. Preview it again.';
const toolsMissing = 'Install matching PostgreSQL 16–18 or MySQL 8.0/8.4 server and client tools, then retry.';
const toolsUnverified = 'Could not verify the installed database tools. Refresh and try again.';
const portBusy = 'Choose a free port for the development database.';
const failed =
  'Could not initialize the native database. Verify the local installation and directory permissions.';
const deleteConfirmation = 'Stop the database and type the exact directory name to delete its data.';
export const nativeRemovalBlocked = 'Delete the dedicated native database before removing this project.';

const owner = project => databaseKey(project.id, project.folderIdentity);
const storageName = record => 'stackforge-' + record.engine + '-' + record.key;
const pidName = engine => (engine === 'postgres' ? 'postmaster.pid' : 'stackforge.pid');
const validPort = port => Number.isInteger(port) && port >= 1024 && port <= 65535;
const notFound = error => {
  if (error.code !== 'ENOENT') throw error;
};
const exists = async path => Boolean(await lstat(path).catch(notFound));

export function nativeProjectDatabase({
  registry,
  directory,
  vault,
  verifyShared,
  command = run,
  probePort = portAvailable,
  probeListening = databasePortOpen,
  discoverTools = findNativeDatabaseTools,
  launch = launchNativeDatabase
}) {
  const salt = randomBytes(32).toString('hex');
  const current = project => registry.value.development[project.id];
  const persist = (project, record) => registry.saveDevelopment(project.id, record);

  async function verifyProject(project) {
    if (!directory || !project.imported || !project.unmanaged || !project.folderIdentity)
      throw new Error(nativeIdentityChanged);
    await resolveStartup(project, []);
  }

  async function tools(engine, signal) {
    if (!directory || !Object.hasOwn(engines, engine)) return { status: 'unsupported' };
    return discoverTools(engine, { command, signal });
  }

  async function verifyFiles(project, record, deleting = false) {
    if (
      record?.provider !== 'native' ||
      record.owner !== owner(project) ||
      !/^[a-f\d]{32}$/.test(record.key) ||
      !Object.hasOwn(engines, record.engine) ||
      !nativeCatalogName(record.name) ||
      !validPort(record.port)
    )
      throw new Error(nativeIdentityChanged);
    await verifyProject(project);
    const root = await realpath(directory).catch(() => undefined);
    if (!root || typeof record.root !== 'string' || projectPathKey(root) !== projectPathKey(record.root))
      throw new Error(nativeIdentityChanged);
    await assertDirectoryIdentity(directory, record.rootIdentity, nativeIdentityChanged);
    const instance = join(root, storageName(record));
    const tombstone = instance + '.deleting';
    const folder = deleting && !(await exists(instance)) ? tombstone : instance;
    const data = join(folder, 'data');
    if (deleting && !(await exists(folder))) return { folder, instance, tombstone, missing: true };
    await assertDirectoryIdentity(folder, record.instanceIdentity, nativeIdentityChanged);
    if (!deleting || (await exists(data)))
      await assertDirectoryIdentity(data, record.dataIdentity, nativeIdentityChanged);
    return { folder, instance, tombstone, data, pid: join(data, pidName(record.engine)) };
  }

  async function getDriver(record, files, signal, resolved) {
    const toolchain =
      resolved ?? (await discoverTools(record.engine, { command, signal, binDirectory: record.toolDirectory }));
    if (
      toolchain.status !== 'ready' ||
      typeof record.toolDirectory !== 'string' ||
      projectPathKey(toolchain.directory) !== projectPathKey(record.toolDirectory) ||
      nativeVersionFamily(record.engine, toolchain.version) !== record.toolVersion
    )
      throw new Error(toolsMissing);
    let credentials;
    try {
      credentials = JSON.parse(await vault.read(record.credentials));
    } catch {
      throw new Error('The operating system credential store is unavailable.');
    }
    const driver = engines[record.engine]({
      ...record,
      command,
      toolchain,
      credentials,
      data: files.data,
      signal
    });
    return { credentials, driver, toolchain };
  }

  async function inspect(project, signal) {
    const record = current(project);
    const files = await verifyFiles(project, record, record.deleting);
    const listening = !record.deleting && (await probeListening(nativeHost, record.port));
    const markedRunning = files.pid && (await exists(files.pid));
    let verified = false;
    if (listening && record.identity) {
      try {
        const { driver } = await getDriver(record, files, signal);
        verified = Boolean(await driver.inspect(record.identity));
      } catch (error) {
        if (error.name === 'AbortError') throw error;
      }
    }
    const status =
      verified && record.configured
        ? 'ready'
        : !record.deleting && record.configured && !markedRunning && !listening
          ? 'stopped'
          : 'incomplete';
    return {
      status,
      provider: 'native',
      engine: record.engine,
      host: nativeHost,
      port: record.port,
      name: record.name,
      storage: storageName(record),
      canStart: !record.deleting && ((!listening && !markedRunning) || (verified && !record.configured)),
      canStop: verified,
      canDelete: !listening && !markedRunning,
      connections: status === 'ready' ? await developmentConnections(project, record.directory, record.engine) : []
    };
  }

  async function plan(project, payload, signal) {
    const { name, port, targetId, mode } = payload;
    if (current(project) || !nativeCatalogName(name) || !validPort(port))
      throw new Error('Choose an unused database name and a port from 1024 to 65535.');
    const { options } = await developmentOptions(project, Object.keys(engines));
    const selected = options.find(option => option.id === targetId && option.canCreate);
    if (!selected) throw new Error('Choose a compatible database service and refresh detection if it changed.');
    const { directory: serviceDirectory, engine } = selected;
    const toolchain = await tools(engine, signal);
    if (toolchain.status !== 'ready')
      throw new Error(toolchain.status === 'unverified' ? toolsUnverified : toolsMissing);
    const connections = await developmentConnections(project, serviceDirectory, engine);
    const details =
      typeof payload.plan === 'string' && /^(\d{13})\.([a-f\d]{32})\.[a-f\d]{64}$/.exec(payload.plan);
    const expiry = mode === 'preview' ? Date.now() + 300000 : Number(details?.[1]);
    const key = mode === 'preview' ? randomBytes(16).toString('hex') : details?.[2];
    const approval = [
      expiry,
      key,
      databaseKey(salt, owner(project), engine, toolchain.identity, name, port, targetId, connections, expiry, key)
    ].join('.');
    if (
      mode === 'create' &&
      (!details || expiry <= Date.now() || payload.plan !== approval || payload.confirm !== name)
    )
      throw new Error(stale);
    if (Object.values(registry.value.development).some(record => record.port === port) || !(await probePort(port)))
      throw new Error(portBusy);
    const record = {
      provider: 'native',
      owner: owner(project),
      key,
      name,
      port,
      directory: serviceDirectory,
      engine,
      toolDirectory: toolchain.directory,
      toolVersion: nativeVersionFamily(engine, toolchain.version)
    };
    if (mode === 'preview')
      return {
        public: {
          plan: approval,
          provider: 'native',
          engine,
          version: toolchain.version,
          host: nativeHost,
          name,
          port,
          targetId,
          directory: serviceDirectory,
          storage: storageName(record),
          connections
        }
      };
    return { record, toolchain };
  }

  async function createRecord(project, record, signal) {
    throwIfCancelled(signal);
    await verifyProject(project);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const rootIdentity = directoryIdentity(await lstat(directory, { bigint: true }));
    if (!rootIdentity) throw new Error(nativeIdentityChanged);
    const root = await realpath(directory);
    if (process.platform === 'win32' && (!/^[a-z]:\\/i.test(root) || /[%!^&|<>]/.test(root)))
      throw new Error(nativeIdentityChanged);
    const folder = join(root, storageName(record));
    const data = join(folder, 'data');
    const credentials = await vault.save(
      JSON.stringify({ admin: randomBytes(24).toString('hex'), application: randomBytes(24).toString('hex') })
    );
    let madeFolder, madeData;
    try {
      await mkdir(folder, { mode: 0o700 });
      madeFolder = true;
      await restrictNativeDirectory(folder, command, signal);
      await mkdir(data, { mode: 0o700 });
      madeData = true;
      const instanceIdentity = directoryIdentity(await lstat(folder, { bigint: true }));
      const dataIdentity = directoryIdentity(await lstat(data, { bigint: true }));
      if (!instanceIdentity || !dataIdentity) throw new Error(nativeIdentityChanged);
      const next = { ...record, credentials, root, rootIdentity, instanceIdentity, dataIdentity };
      await verifyFiles(project, next);
      await persist(project, next);
      return next;
    } catch (error) {
      if (madeData) await rmdir(data).catch(() => {});
      if (madeFolder) await rmdir(folder).catch(() => {});
      await vault.remove(credentials);
      if (error.name === 'AbortError') throw error;
      throw new Error(failed);
    }
  }

  async function start(project, record, files, signal, resolved) {
    if (record.deleting) throw new Error(nativeIdentityChanged);
    const { driver, credentials } = await getDriver(record, files, signal, resolved);
    throwIfCancelled(signal);
    if (!record.initialized) {
      if ((await readdir(files.data)).length || !(await probePort(record.port))) throw new Error(failed);
      try {
        if (record.engine === 'postgres')
          await withNativeBootstrapFile(files.folder, credentials.admin + '\n', driver.initialize, {
            command,
            signal
          });
        else await driver.initialize();
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        throw new Error(failed);
      }
      record = { ...record, initialized: true };
      await verifyFiles(project, record);
      await persist(project, record);
    }
    let identity;
    if (await probeListening(nativeHost, record.port)) {
      if (!record.identity && !(await exists(files.pid))) throw new Error(portBusy);
      try {
        identity = await driver.inspect(record.identity);
      } catch {
        throw new Error(nativeIdentityChanged);
      }
    } else {
      if (await exists(files.pid)) throw new Error(nativeIdentityChanged);
      await verifyFiles(project, record);
      if (!(await probePort(record.port))) throw new Error(portBusy);
      const begin = initFile => launch(driver, { initFile, expected: record.identity, signal });
      identity =
        driver.startupSql && !record.configured
          ? await withNativeBootstrapFile(files.folder, driver.startupSql, begin, { command, signal })
          : await begin();
    }
    if (!record.identity) {
      record = { ...record, identity };
      await verifyFiles(project, record);
      await persist(project, record);
    }
    try {
      await driver.configure(identity);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      throw new Error(failed);
    }
    if (!record.configured) await persist(project, { ...record, configured: true });
  }

  async function action(project, payload, signal) {
    await verifyProject(project);
    const { mode } = payload;
    let record = current(project);
    let resolved;
    if (mode === 'create' || mode === 'preview') {
      const proposal = await plan(project, payload, signal);
      if (mode === 'preview') return proposal.public;
      record = await createRecord(project, proposal.record, signal);
      resolved = proposal.toolchain;
    }
    let files = await verifyFiles(project, record, record?.deleting);
    if (mode === 'create' || mode === 'start') await start(project, record, files, signal, resolved);
    else if (mode === 'delete') {
      if (
        payload.confirm !== storageName(record) ||
        !(await probePort(record.port)) ||
        (files.pid && (await exists(files.pid)))
      )
        throw new Error(deleteConfirmation);
      await verifyShared(project, { host: nativeHost, port: record.port, engine: record.engine });
      throwIfCancelled(signal);
      files = await verifyFiles(project, record, record.deleting);
      if (!(await probePort(record.port)) || (files.pid && (await exists(files.pid))))
        throw new Error(deleteConfirmation);
      if (!record.deleting) {
        record = { ...record, deleting: true };
        await persist(project, record);
      }
      if (!files.missing) {
        if (files.folder !== files.tombstone) {
          if (await exists(files.tombstone)) throw new Error(nativeIdentityChanged);
          await rename(files.folder, files.tombstone);
        }
        files = await verifyFiles(project, record, true);
        if (!files.missing) await rm(files.folder, { recursive: true });
      }
      await vault.remove(record.credentials);
      await persist(project, undefined);
    } else if (mode === 'stop' || mode === 'save') {
      if (!record.identity || record.deleting) throw new Error(nativeIdentityChanged);
      const { driver, credentials } = await getDriver(record, files, signal);
      try {
        await driver.inspect(record.identity);
        if (mode === 'stop') await driver.stop(record.identity);
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        throw new Error(nativeIdentityChanged);
      }
      if (mode === 'save') {
        const connections =
          record.configured && (await developmentConnections(project, record.directory, record.engine));
        const requirement =
          connections &&
          connections.find(item => item.id === payload.requirementId && item.revision === payload.revision);
        if (!requirement)
          throw new Error(
            'Choose a detected connection variable and wait for the development database to be ready.'
          );
        return writeDevelopmentConnection(
          project,
          requirement,
          {
            host: nativeHost,
            port: record.port,
            name: record.name,
            user: nativeUser,
            password: credentials.application,
            scheme: record.engine === 'postgres' ? 'postgresql' : 'mysql'
          },
          signal
        );
      }
    } else throw new Error(stale);
    return { changed: true };
  }

  async function client(project, endpoint, signal, expectedTargetId) {
    const record = current(project);
    if (
      !record ||
      endpoint.engine !== record.engine ||
      endpoint.host !== nativeHost ||
      endpoint.port !== record.port ||
      endpoint.name !== record.name
    )
      return;
    if (expectedTargetId || !record.configured || record.deleting) throw new Error(nativeIdentityChanged);
    const files = await verifyFiles(project, record);
    const { driver, toolchain } = await getDriver(record, files, signal);
    const postgres = record.engine === 'postgres';
    async function verify() {
      if (current(project) !== record) throw new Error(nativeIdentityChanged);
      await verifyFiles(project, record);
      await driver.inspect(record.identity);
    }
    return {
      async installation() {
        const listening = await probeListening(nativeHost, record.port);
        let serviceStatus = listening || (await exists(files.pid)) ? 'unknown' : 'stopped';
        if (listening) {
          try {
            await verify();
            serviceStatus = 'running';
          } catch (error) {
            if (error.name === 'AbortError') throw error;
          }
        }
        return {
          kind: 'project-native',
          serviceStatus,
          clientVersion: toolchain.version,
          portOpen: serviceStatus === 'running'
        };
      },
      async command(program, args, options) {
        await verify();
        const env = nativeDatabaseEnvironment(options.env);
        if (postgres) {
          const endpointFlag = flag => args[args.indexOf(flag) + 1];
          const catalog = endpointFlag('-d');
          if (
            !['psql', 'pg_dump', 'pg_restore'].includes(program) ||
            endpointFlag('-h') !== nativeHost ||
            endpointFlag('-p') !== String(record.port) ||
            (catalog !== record.name && (program !== 'psql' || catalog !== 'postgres'))
          )
            throw new Error(nativeIdentityChanged);
          const binary = program === 'psql' ? toolchain.programs.client : toolchain.programs[program];
          if (!binary) throw new Error('Install the database command-line client and add it to PATH.');
          for (const key of [
            'PGPASSWORD',
            'PGCONNECT_TIMEOUT',
            'PGOPTIONS',
            'PGSSLMODE',
            'PGGSSENCMODE',
            'PGAPPNAME'
          ]) {
            if (options.env[key] !== undefined) env[key] = options.env[key];
          }
          return command(binary, args, { ...options, env });
        }
        const catalog =
          program === 'mysql'
            ? args.find(arg => arg.startsWith('--database='))?.slice(11)
            : args[args.indexOf('--') + 1];
        if (
          !['mysql', 'mysqldump'].includes(program) ||
          !args.includes('--host=' + nativeHost) ||
          !args.includes('--port=' + record.port) ||
          (catalog !== record.name && (program !== 'mysql' || catalog !== undefined))
        )
          throw new Error(nativeIdentityChanged);
        const binary = program === 'mysql' ? toolchain.programs.client : toolchain.programs.mysqldump;
        if (!binary) throw new Error('Install the database command-line client and add it to PATH.');
        const local = args.filter(
          arg => arg !== '--no-login-paths' && !arg.startsWith('--ssl-mode=') && !arg.startsWith('--ssl-ca=')
        );
        local.splice(1, 0, '--ssl-mode=VERIFY_CA', '--ssl-ca=' + join(files.data, 'ca.pem'));
        return command(binary, local, {
          ...options,
          env: {
            ...env,
            MYSQL_TEST_LOGIN_FILE: join(files.data, 'stackforge-unused-login'),
            MYSQL_PWD: options.env.MYSQL_PWD
          }
        });
      }
    };
  }

  return { inspect, action, tools, client };
}
