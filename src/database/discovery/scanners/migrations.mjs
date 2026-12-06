import { alembicConfig } from '../../migrations/alembic-config.mjs';
import { flywaySources } from '../../migrations/flyway-config.mjs';
import { liquibaseSources } from '../../migrations/liquibase-config.mjs';
import { databaseKey, pathLabel, projectText } from '../shared.mjs';

export async function scanServiceMigrations({
  projectId,
  folder,
  directory,
  files,
  pom,
  localConfigs,
  jvmConfigs,
  migrationSources
}) {
  let limited = false;
  const alembic = await alembicConfig(folder, files);
  if (alembic) {
    const source = pathLabel(directory, alembic.file);
    migrationSources.push({
      id: databaseKey(projectId, 'alembic', source),
      adapter: 'alembic',
      source,
      directory,
      versions: alembic.versions
    });
  }
  const configTexts = new Map();
  const input = {
    files,
    pom,
    configs: [...localConfigs.slice(0, 20), ...jvmConfigs.slice(0, 20).map(file => 'src/main/resources/' + file)],
    read(file) {
      if (!configTexts.has(file)) configTexts.set(file, projectText(folder, file));
      return configTexts.get(file);
    }
  };
  for (const [adapter, scanned] of /** @type {const} */ ([
    ['flyway', await flywaySources(input)],
    ['liquibase', await liquibaseSources(input)]
  ])) {
    limited ||= scanned.limited;
    for (const { file, ...config } of scanned.sources) {
      const document = 'document' in config ? config.document : undefined;
      if ('document' in config) delete config.document;
      const source = pathLabel(directory, file);
      migrationSources.push({
        id: databaseKey(projectId, adapter, source, config.scope, config.profile, document),
        adapter,
        source,
        directory,
        ...config
      });
    }
  }
  return limited;
}
