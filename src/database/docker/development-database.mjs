import { randomBytes } from 'node:crypto';
import {
  dockerEndpointKind,
  pinDockerEndpointEnvironment,
  resolveDockerEndpoint
} from '../../platform/docker-context.mjs';
import { portAvailable } from '../../platform/ports.mjs';
import { run, throwIfCancelled } from '../../platform/process.mjs';
import { meetsToolMinimum } from '../../platform/tool-versions.mjs';
import { resolveStartup } from '../../workspace/service-directories.mjs';
import {
  developmentConnections as connections,
  developmentOptions,
  writeDevelopmentConnection
} from '../development-setup.mjs';
import { databaseKey } from '../discovery/shared.mjs';
import {
  developmentEngineNames,
  developmentEngines,
  engineOf,
  strategyOf,
  validDevelopmentName
} from './development-engines.mjs';

const user = 'stackforge';
const host = '127.0.0.1';
const changed = 'The development database container or volume could not be verified.';
const stale = 'The development database plan changed. Preview it again.';
const localContext = 'Select a local Docker context to manage the development database.';
const engineOffline =
  'Could not reach the local Docker Engine. Start Docker Desktop or the Docker Engine, then retry.';
const engineUnverified = 'Could not verify the local Docker Engine. Check its status and retry.';
const linuxMode = 'Switch Docker to Linux containers, then retry.';
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const containerId = /^[a-f\d]{64}$/;
const id = /^[a-f\d]{32}$/;
const validPort = port => Number.isInteger(port) && port >= 1024 && port <= 65535;

async function mutate(cli, args, options) {
  try {
    return await cli(args, options);
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    if (/address already in use|port is already allocated|ports are not available/i.test(error.message)) {
      throw new Error('Choose a free port for the development database.');
    }
    if (/volume is in use/i.test(error.message))
      throw new Error('Another Docker container still uses this database volume.');
    throw new Error(
      'Docker could not finish the database operation. Check Docker Desktop or Docker Engine and retry.'
    );
  }
}

export async function dockerSession(command, signal) {
  const base = { stdoutOnly: true, stdoutLimit: 32 * 1024, signal, timeout: 15000 };
  /** @type {NodeJS.ProcessEnv} */
  let env = { ...process.env, LC_ALL: 'C' };
  async function probe(args, message) {
    try {
      return await command('docker', args, { ...base, env });
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      if (error.code === 'ENOENT' || /\bspawn docker(?:\.exe)? ENOENT\b/i.test(error.message)) {
        throw new Error('Docker CLI was not found. Install Docker Desktop or Docker Engine first.');
      }
      throw new Error(message);
    }
  }
  const endpoint = await resolveDockerEndpoint(args => probe(args, localContext), env).catch(error => {
    if (error instanceof SyntaxError) throw new Error(localContext);
    throw error;
  });
  const kind = dockerEndpointKind(endpoint);
  if (kind === 'windows') throw new Error(linuxMode);
  if (kind !== 'local') throw new Error(localContext);
  env = pinDockerEndpointEnvironment(env);
  const output = await probe(
    ['--host', endpoint, 'info', '--format', '[{{json .ID}},{{json .ServerVersion}},{{json .OSType}}]'],
    engineOffline
  );
  let info;
  try {
    info = JSON.parse(output);
  } catch {
    throw new Error(engineUnverified);
  }
  if (!Array.isArray(info)) throw new Error(engineUnverified);
  const [daemon, version, os] = info;
  if (os === 'windows') throw new Error(linuxMode);
  const major = typeof version === 'string' && /^(\d+)\./.exec(version);
  if (typeof daemon !== 'string' || !daemon || os !== 'linux' || !major) throw new Error(engineUnverified);
  if (!meetsToolMinimum('docker-engine', version))
    throw new Error('Update the local Docker Engine to version 28 or newer, then retry.');
  /** @param {string[]} args @param {import('../../platform/process.mjs').CommandOptions & { extraEnv?: NodeJS.ProcessEnv }} [config] */
  const cli = (args, { extraEnv, signal: operationSignal = signal, ...options } = {}) =>
    command('docker', ['--host', endpoint, ...args], {
      ...base,
      ...options,
      signal: operationSignal,
      env: { ...env, ...extraEnv }
    });
  return { cli, daemon };
}

const nameOf = record => strategyOf(record).prefix + record.key;
const volumeName = record => nameOf(record) + '-data';

async function inspectDocker(cli, kind, name, format = '{{json .}}') {
  try {
    return JSON.parse(await cli([kind, 'inspect', '--format', format, name]));
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    if (/No such (?:container|object|volume)\b/i.test(error.message)) return;
    throw new Error(changed);
  }
}

async function owned(cli, record) {
  const strategy = strategyOf(record);
  const { label, port: servicePort, image, data, inspectFields, ignoreMount, validTmpfs } = strategy;
  const socket = servicePort + '/tcp';
  const volume = await inspectDocker(cli, 'volume', volumeName(record));
  if (
    volume &&
    (volume.Name !== volumeName(record) ||
      volume.Labels?.[label] !== record.key ||
      volume.Driver !== 'local' ||
      volume.Scope !== 'local' ||
      Object.keys(volume.Options ?? {}).length ||
      !volume.CreatedAt ||
      (record.created && record.created !== volume.CreatedAt))
  )
    throw new Error(changed);
  // Select only the required fields. Full container inspection includes credentials.
  const container = await inspectDocker(
    cli,
    'container',
    nameOf(record),
    '[' +
      [
        '.Id',
        '.Config.Labels',
        '.Config.Image',
        '.State.Status',
        '.Mounts',
        '.HostConfig.PortBindings',
        '.HostConfig.NetworkMode',
        '.NetworkSettings.Ports',
        ...inspectFields
      ]
        .map(field => '{{json ' + field + '}}')
        .join(',') +
      ']'
  );
  if (!container) return { volume };
  const [identity, labels, configuredImage, status, mounts, bindings, network, published, tmpfs] = container;
  const [port] = bindings?.[socket] ?? [];
  const [mount, ...additional] = (mounts ?? []).filter(item => !ignoreMount(item));
  if (
    !volume ||
    !containerId.test(identity) ||
    (record.container && record.container !== identity) ||
    labels?.[label] !== record.key ||
    configuredImage !== image ||
    network !== 'bridge' ||
    additional.length ||
    mount?.Type !== 'volume' ||
    mount.Name !== volume.Name ||
    mount.Destination !== data ||
    !mount.RW ||
    !validTmpfs(tmpfs) ||
    Object.keys(bindings ?? {}).length !== 1 ||
    bindings[socket]?.length !== 1 ||
    port.HostIp !== host ||
    port.HostPort !== String(record.port)
  )
    throw new Error(changed);
  const actual = published?.[socket];
  const publishedOnLoopback =
    actual?.length === 1 && actual[0].HostIp === host && actual[0].HostPort === String(record.port);
  return { volume, container: identity, status, publishedOnLoopback };
}

async function ready(cli, record, target) {
  if (target.status !== 'running') return false;
  try {
    return await strategyOf(record).isReady(cli, record, target);
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    return false;
  }
}

export function developmentDatabase({ registry, verifyShared, command = run, probePort = portAvailable }) {
  const salt = randomBytes(16).toString('hex');
  function assertProject(project) {
    if (!project.imported || !project.unmanaged || !uuid.test(project.id) || !project.folderIdentity) {
      throw new Error('Development databases are available for verified external imports and clones.');
    }
  }
  const owner = project => databaseKey(project.id, project.folderIdentity);
  const historyTargetId = (project, record) => databaseKey('alembic-docker', project.id, record.key);
  const archiveId = (project, record) => databaseKey('development-database', project.id, record.key);
  const current = project => registry.value.development[project.id];
  const persist = (project, record) => registry.saveDevelopment(project.id, record);
  const reserved = port => Object.values(registry.value.development).some(item => item.port === port);
  function valid(record, project, daemon) {
    if (
      record.daemon !== daemon ||
      record.owner !== owner(project) ||
      !id.test(record.key) ||
      !strategyOf(record) ||
      !validDevelopmentName(record.name, engineOf(record)) ||
      !validPort(record.port)
    )
      throw new Error(changed);
  }

  async function databasePassword(cli, container, record) {
    const config = await inspectDocker(cli, 'container', container, '{{json .Config.Env}}');
    const prefix = strategyOf(record).password + '=';
    const passwords = config?.filter(
      entry => entry.startsWith(prefix) && /^[a-f\d]{48}$/.test(entry.slice(prefix.length))
    );
    if (passwords?.length !== 1) throw new Error(changed);
    return passwords[0].slice(prefix.length);
  }

  async function historyTarget(project, engine = 'postgres') {
    await registry.ready;
    const record = current(project);
    const strategy = strategyOf(engine);
    if (
      !record?.container ||
      !record.created ||
      record.deleting ||
      engineOf(record) !== engine ||
      !strategy?.targetFlag ||
      !strategy.historyEligible(record)
    )
      return;
    assertProject(project);
    valid(record, project, record.daemon);
    return {
      id: historyTargetId(project, record),
      name: record.name,
      port: record.port,
      host,
      engine,
      ...strategy.historyExtra(record),
      [strategy.targetFlag]: true
    };
  }

  function summary(record, target, accepting) {
    const strategy = strategyOf(record);
    const status =
      target.status === 'running'
        ? accepting
          ? 'ready'
          : strategy.startingStatus
        : record.deleting || !target.container
          ? 'incomplete'
          : 'stopped';
    return {
      host,
      engine: engineOf(record),
      name: record.name,
      ...strategy.summaryExtra(record),
      port: record.port,
      volume: volumeName(record),
      status,
      canStart:
        !record.deleting &&
        (!record.created || Boolean(target.volume)) &&
        (!record.container || Boolean(target.container)),
      canStop: target.status === 'running',
      canDelete: !target.container || ['created', 'exited'].includes(target.status)
    };
  }

  async function inspect(project, signal) {
    assertProject(project);
    await registry.ready;
    const record = current(project);
    if (!record) {
      const defaultPorts = {};
      for (const strategy of Object.values(developmentEngines)) {
        let candidate = strategy.defaultHostPort;
        while (reserved(candidate) && candidate < 65535) candidate++;
        defaultPorts[strategy.defaultPortKey] = candidate;
      }
      return {
        status: 'absent',
        ...defaultPorts,
        ...(await developmentOptions(project, developmentEngineNames))
      };
    }
    const { cli, daemon } = await dockerSession(command, signal);
    valid(record, project, daemon);
    const strategy = strategyOf(record);
    const target = await owned(cli, record);
    const accepting = await ready(cli, record, target);
    const options = accepting
      ? await connections(project, record.directory, engineOf(record)).catch(() => [])
      : [];
    const capabilities =
      accepting && (await strategy.archiveCapabilities({ cli, container: target.container, record, signal }));
    return {
      ...summary(record, target, accepting),
      connections: options,
      ...(capabilities && { archive: { id: archiveId(project, record), ...capabilities } })
    };
  }

  async function client(project, endpoint, signal, expectedTargetId) {
    await registry.ready;
    const record = current(project);
    const strategy = record && strategyOf(record);
    if (
      !record ||
      !strategy?.targetFlag ||
      endpoint.engine !== engineOf(record) ||
      endpoint.host !== host ||
      endpoint.port !== record.port ||
      endpoint.name !== record.name
    )
      return;
    if (expectedTargetId && historyTargetId(project, record) !== expectedTargetId) throw new Error(changed);
    assertProject(project);
    await resolveStartup(project, []);
    const { cli, daemon } = await dockerSession(command, signal);
    valid(record, project, daemon);
    async function verify() {
      if (!record.container || !record.created || current(project) !== record || record.deleting)
        throw new Error(changed);
      const target = await owned(cli, record);
      if (target.container !== record.container) throw new Error(changed);
      return target;
    }
    const target = await verify();
    return strategy.createClient({
      cli,
      record,
      target,
      verify,
      getRecord: () => record,
      user,
      host,
      changed,
      databasePassword
    });
  }

  async function archiveBinding(project, bindingId) {
    await registry.ready;
    const record = current(project);
    if (!record || bindingId !== archiveId(project, record)) return;
    return {
      id: bindingId,
      instanceId: bindingId,
      instance: { name: record.name, engine: engineOf(record), provider: 'development' }
    };
  }

  async function archiveTarget(project, bindingId, signal) {
    await registry.ready;
    let record = current(project);
    if (!record || bindingId !== archiveId(project, record)) throw new Error(changed);
    const engine = engineOf(record);
    const strategy = strategyOf(record);
    const { cli: runDocker, daemon } = await dockerSession(command, signal);
    let writing = false;
    // Finish catalog verification and ownership updates even if the browser disconnects during the write.
    const cli = (args, options) => runDocker(args, writing ? { ...options, signal: null } : options);
    async function verify() {
      await resolveStartup(project, []);
      if (record !== current(project) || record.deleting) throw new Error(changed);
      valid(record, project, daemon);
      const target = await owned(cli, record);
      if (
        !record.container ||
        target.container !== record.container ||
        target.status !== 'running' ||
        !target.publishedOnLoopback
      )
        throw new Error(changed);
      await strategy.verifyArchive({ cli, container: target.container, record });
      return target;
    }
    const endpoints = [{ host, engine, port: record.port, name: strategy.catalog(record) }];
    return strategy.createArchiveTarget({
      cli,
      record,
      daemon,
      verify,
      signal,
      endpoints,
      changed,
      beginWrite: () => {
        writing = true;
      },
      updateRecord: async next => {
        await persist(project, next);
        record = next;
      }
    });
  }

  async function action(project, payload, signal) {
    assertProject(project);
    await registry.ready;
    const { mode, name, port, targetId } = payload;
    if (!['preview', 'create', 'start', 'stop', 'save', 'delete'].includes(mode)) throw new Error(stale);
    const { cli, daemon } = await dockerSession(command, signal);
    let record = current(project);
    if (mode === 'preview' || mode === 'create') {
      if (record || !validDevelopmentName(name) || !validPort(port))
        throw new Error('Choose an unused database name and a port from 1024 to 65535.');
      await resolveStartup(project, []);
      const { options } = await developmentOptions(project, developmentEngineNames);
      const selected = options.find(option => option.id === targetId && option.canCreate);
      if (!selected) throw new Error('Choose a compatible database service and refresh detection if it changed.');
      const { engine, directory } = selected;
      const selectedStrategy = strategyOf(engine);
      if (!selectedStrategy || !validDevelopmentName(name, engine))
        throw new Error('Choose an unused database name and a port from 1024 to 65535.');
      if (mode === 'create') selectedStrategy.validateCreatePayload(payload);
      const settings = await connections(project, directory, engine);
      const prior =
        typeof payload.plan === 'string' && /^(\d{13})\.([a-f\d]{32})\.[a-f\d]{64}$/.exec(payload.plan);
      const expiry = mode === 'preview' ? String(Date.now() + 300000) : prior?.[1];
      const key = mode === 'preview' ? randomBytes(16).toString('hex') : prior?.[2];
      const plan = [
        expiry,
        key,
        databaseKey(salt, owner(project), daemon, name, port, selected.id, settings, expiry, key)
      ].join('.');
      if (
        mode === 'create' &&
        (!expiry || Number(expiry) <= Date.now() || payload.plan !== plan || payload.confirm !== name)
      )
        throw new Error(stale);
      if (reserved(port) || !(await probePort(port)))
        throw new Error('Choose a free port for the development database.');
      if (mode === 'preview')
        return {
          plan,
          name,
          port,
          host,
          image: selectedStrategy.image,
          targetId,
          directory,
          engine,
          volume: volumeName({ key, engine }),
          connections: settings,
          ...selectedStrategy.previewExtra()
        };
      throwIfCancelled(signal);
      record = { owner: owner(project), daemon, name, port, key, directory, engine };
      await persist(project, record);
    } else {
      if (!record) throw new Error(stale);
      valid(record, project, daemon);
    }
    const engine = engineOf(record);
    const strategy = strategyOf(record);
    const { label, port: servicePort, data, image, scheme, createTimeout } = strategy;
    let target = await owned(cli, record);
    if (mode === 'create' || mode === 'start') {
      await resolveStartup(project, []);
      if (record.deleting || (record.container && !target.container) || (record.created && !target.volume))
        throw new Error(changed);
      if (!target.volume) {
        await mutate(cli, [
          'volume',
          'create',
          '--driver',
          'local',
          '--label',
          label + '=' + record.key,
          volumeName(record)
        ]);
        target = await owned(cli, record);
        if (!target.volume) throw new Error(changed);
      }
      if (!record.created) {
        record = { ...record, created: target.volume.CreatedAt };
        await persist(project, record);
      }
      if (!target.container) {
        const spec = strategy.containerSpec(record, user);
        await mutate(
          cli,
          [
            'container',
            'create',
            '--name',
            nameOf(record),
            '--label',
            label + '=' + record.key,
            '--network',
            'bridge',
            '--publish',
            host + ':' + record.port + ':' + servicePort,
            '--mount',
            'type=volume,src=' + volumeName(record) + ',dst=' + data,
            ...spec.dockerFlags,
            ...spec.variables.flatMap(value => ['--env', value]),
            image,
            ...spec.commandArgs
          ],
          { timeout: createTimeout, extraEnv: spec.extraEnv }
        );
        target = await owned(cli, record);
      }
      if (!target.container) throw new Error(changed);
      if (!record.container) {
        record = { ...record, container: target.container };
        await persist(project, record);
      }
      if (target.status !== 'running') {
        await resolveStartup(project, []);
        await mutate(cli, ['container', 'start', target.container]);
      }
      await strategy.initialize(cli, target.container, record, signal, next => persist(project, next));
    } else if (mode === 'stop' && target.container && target.status === 'running') {
      await mutate(cli, ['container', 'stop', target.container], { timeout: 30000 });
    } else if (mode === 'delete') {
      if (
        payload.confirm !== volumeName(record) ||
        (target.container && !['created', 'exited'].includes(target.status))
      ) {
        throw new Error('Stop the database and type the exact volume name to delete its data.');
      }
      await verifyShared(project, { host, port: record.port, engine });
      await persist(project, { ...record, deleting: true });
      target = await owned(cli, record);
      if (target.container) await mutate(cli, ['container', 'rm', target.container]);
      if ((await owned(cli, record)).volume) await mutate(cli, ['volume', 'rm', volumeName(record)]);
      if (Object.values(await owned(cli, record)).some(Boolean)) throw new Error(changed);
      await persist(project, undefined);
    } else if (mode === 'save') {
      const requirement = (await connections(project, record.directory, engine)).find(
        item => item.id === payload.requirementId
      );
      if (!requirement || requirement.revision !== payload.revision || !(await ready(cli, record, target))) {
        throw new Error(
          'Choose a detected connection variable and wait for the development database to be ready.'
        );
      }
      const password = await databasePassword(cli, target.container, record);
      return writeDevelopmentConnection(
        project,
        requirement,
        {
          host,
          port: record.port,
          name: strategy.catalog(record),
          user,
          password,
          scheme,
          query: strategy.querySuffix(record)
        },
        signal
      );
    }
    return { changed: true };
  }

  return {
    inspect,
    action,
    client,
    historyTarget,
    archiveTarget,
    archiveBinding,
    async guardRemoval(project) {
      await registry.ready;
      if (current(project)) throw new Error('Delete the dedicated database volume before removing this project.');
    }
  };
}
