// @ts-check
import { databaseKey, engineNames, databaseName } from './discovery.mjs';

/** @typedef {'docker' | 'sqlite' | 'local' | 'remote'} DatabaseProvider */
/** @typedef {{ id: string, projectId: string, requirementId: string, instanceId: string }} DatabaseBinding */
/** @typedef {{ id: string, engine: string, provider: DatabaseProvider, host?: string, port?: number }} DatabaseServer */
/**
 * @typedef {object} DatabaseInstance
 * @property {string} id
 * @property {string} engine
 * @property {DatabaseProvider} provider
 * @property {string} [serverId]
 * @property {string} [name]
 * @property {string} [path]
 * @property {'external' | 'unverified'} ownership
 */
/** @typedef {{ server?: DatabaseServer, instance: DatabaseInstance, binding: DatabaseBinding }} DatabaseResource */
/**
 * @typedef {object} DatabaseRequirement
 * @property {string} id
 * @property {string} engine
 * @property {string} kind
 * @property {string} status
 * @property {string} [variant]
 * @property {string} [host]
 * @property {string} [name]
 * @property {number} [port]
 * @property {string} [path]
 */

/** @param {string | undefined} host */
export function localTarget(host) {
  return host !== undefined && ['127.0.0.1', '::1', 'localhost'].includes(host);
}

/**
 * @param {Pick<import('../contracts/project-record.mjs').ProjectRecord, 'id'>} project
 * @param {DatabaseRequirement} requirement
 * @param {number} [port]
 * @returns {DatabaseResource | undefined}
 */
export function databaseResource(project, requirement, port) {
  const { engine, host, name, path, kind } = requirement;
  if (!Object.hasOwn(engineNames, engine)) return;
  if (requirement.variant === 'cockroach' || requirement.variant === 'singlestore') return;
  if (requirement.status === 'placeholder' || requirement.status === 'ambiguous') return;
  const provider =
    kind === 'compose'
      ? 'docker'
      : path
        ? 'sqlite'
        : host && name
          ? localTarget(host)
            ? 'local'
            : 'remote'
          : undefined;
  if (!provider) return;
  const serverId =
    provider === 'sqlite'
      ? undefined
      : provider === 'docker'
        ? databaseKey(provider, project.id, requirement.id)
        : databaseKey(engine, host === 'localhost' ? '127.0.0.1' : host, requirement.port);
  const instanceId = databaseKey(
    provider,
    serverId,
    provider === 'docker' ? undefined : name,
    path && project.id,
    path
  );
  return {
    ...(serverId && {
      server: {
        id: serverId,
        engine,
        provider,
        ...(host && { host }),
        ...(port || requirement.port ? { port: port ?? requirement.port } : {})
      }
    }),
    instance: {
      id: instanceId,
      ...(serverId && { serverId }),
      engine,
      provider,
      ...(name && databaseName.test(name) && { name }),
      ...(path && { path }),
      ownership: provider === 'local' || provider === 'remote' ? 'external' : 'unverified'
    },
    binding: {
      id: databaseKey(project.id, requirement.id, instanceId),
      projectId: project.id,
      requirementId: requirement.id,
      instanceId
    }
  };
}
