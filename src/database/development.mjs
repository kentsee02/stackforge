import { developmentDatabase } from './docker/development-database.mjs';
import { nativeProjectDatabase, nativeRemovalBlocked } from './native/project-database.mjs';

export function developmentProviders({ registry, directory, vault, verifyShared, dockerOptions, nativeOptions }) {
  const docker = developmentDatabase({ registry, verifyShared, ...dockerOptions });
  const native = nativeProjectDatabase({ registry, directory, vault, verifyShared, ...nativeOptions });
  const isNative = project => registry.value.development[project.id]?.provider === 'native';
  return {
    async inspect(project, signal) {
      await registry.ready;
      if (isNative(project)) return native.inspect(project, signal);
      const info = await docker.inspect(project, signal);
      if (info.status !== 'absent' || !('options' in info)) return info;
      const engines = [
        ...new Set(
          info.options
            .filter(option => option.canCreate && ['postgres', 'mysql'].includes(option.engine))
            .map(option => option.engine)
        )
      ];
      const results = await Promise.all(
        engines.map(async engine => {
          const { status, version } = await native.tools(engine, signal);
          return [engine, { status, version }];
        })
      );
      return { ...info, native: Object.fromEntries(results) };
    },
    async action(project, payload, signal) {
      await registry.ready;
      if (payload.provider !== undefined && !['docker', 'native'].includes(payload.provider))
        throw new Error('Choose a database provider.');
      return (isNative(project) || payload.provider === 'native' ? native : docker).action(
        project,
        payload,
        signal
      );
    },
    async client(project, target, signal, expectedTargetId) {
      await registry.ready;
      if (!isNative(project)) return docker.client(project, target, signal, expectedTargetId);
      return native.client(project, target, signal, expectedTargetId);
    },
    async historyTarget(project, engine) {
      await registry.ready;
      if (!isNative(project)) return docker.historyTarget(project, engine);
    },
    async archiveBinding(project, id) {
      await registry.ready;
      if (!isNative(project)) return docker.archiveBinding(project, id);
    },
    async archiveTarget(project, id, signal) {
      await registry.ready;
      if (!isNative(project)) return docker.archiveTarget(project, id, signal);
    },
    async guardRemoval(project) {
      await registry.ready;
      if (isNative(project)) throw new Error(nativeRemovalBlocked);
      await docker.guardRemoval(project);
    }
  };
}
