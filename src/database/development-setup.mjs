import { databaseKey, discoverDatabases } from './discovery.mjs';
import { databaseResource } from './registry.mjs';
import { mysqlEnvironmentOption, saveDatabaseEnvironment, saveMysqlEnvironment } from './environment.mjs';

const guidedEngines = ['postgres', 'mysql', 'sqlserver', 'mongodb', 'redis'];

export async function developmentConnections(project, directory, engine) {
  if (engine === 'sqlserver') return [];
  const { root, requirements, connections } = await discoverDatabases(project, { includeConnections: true });
  const matching = requirements.filter(
    item =>
      item.engine === engine &&
      (!item.declaredEngine || item.declaredEngine === engine) &&
      (!directory || item.directory === directory)
  );
  const urls = matching
    .filter(
      item =>
        /^[A-Z_][A-Z0-9_]*$/.test(item.environmentVariable ?? '') &&
        !connections.get(item.id)?.environmentConflict &&
        (item.status === 'missing' ||
          (item.status === 'placeholder' &&
            item.environmentEdit &&
            (!item.guidedSetup || connections.get(item.id)?.environmentSources?.length === 1)))
    )
    .map(({ id, source, directory, environmentVariable, environmentEdit }) => ({
      id,
      source,
      variable: environmentVariable,
      revision: environmentEdit?.revision,
      file: (directory === '.' ? '' : directory + '/') + (environmentEdit?.file ?? '.env')
    }));
  if (engine !== 'mysql') return urls;
  return [
    ...urls,
    ...(await Promise.all(matching.map(item => mysqlEnvironmentOption(root, item)))).filter(Boolean)
  ];
}

export async function writeDevelopmentConnection(
  project,
  requirement,
  { host, port, name, user, password, scheme, query = '' },
  signal
) {
  const fields = { requirementId: requirement.id, revision: requirement.revision };
  if (requirement.style === 'mysql-fields')
    return saveMysqlEnvironment(project, { ...fields, host, port, name, user, password }, signal);
  return saveDatabaseEnvironment(
    project,
    { ...fields, value: `${scheme}://${user}:${password}@${host}:${port}/${name}${query}` },
    signal
  );
}

export async function developmentOptions(project, supported) {
  const { requirements, limited } = await discoverDatabases(project);
  const groups = new Map();
  for (const item of requirements) {
    if (!guidedEngines.includes(item.engine) && !guidedEngines.includes(item.declaredEngine)) continue;
    // A cache and the application's primary database can coexist in one service directory.
    const group = item.directory + (item.engine === 'redis' && !item.declaredEngine ? '\0redis' : '');
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(item);
  }
  const options = [];
  for (const rows of groups.values()) {
    const { directory } = rows[0];
    const configured = rows.filter(item => item.kind !== 'compose' && (item.orm || item.status !== 'declared'));
    const evidence = configured.length ? configured : rows;
    const engines = new Set(
      evidence.flatMap(item => [item.engine, item.declaredEngine].filter(engine => guidedEngines.includes(engine)))
    );
    const conflict =
      configured.length > 0 &&
      (engines.size > 1 ||
        configured.some(
          item => item.status === 'ambiguous' || (item.declaredEngine && item.declaredEngine !== item.engine)
        ));
    for (const engine of engines) {
      const matching = rows.filter(item => item.engine === engine);
      const variant = matching.find(item => item.variant)?.variant;
      const actions = [
        ...new Map(
          matching
            .filter(item =>
              item.kind === 'compose'
                ? engine !== 'redis' && directory === '.' && !item.variant
                : item.status === 'configured'
            )
            .map(item => {
              const resource = databaseResource(project, item);
              return [
                resource?.instance.id,
                resource && { id: resource.binding.id, source: item.source, provider: resource.instance.provider }
              ];
            })
            .filter(([, action]) => action)
        ).values()
      ];
      const status = conflict
        ? 'conflict'
        : evidence.every(item => item.status === 'declared' && !item.orm)
          ? 'review'
          : 'detected';
      const id = databaseKey(
        project.id,
        directory,
        engine,
        variant,
        limited,
        evidence.map(item => [
          item.id,
          item.status,
          item.declaredEngine,
          item.host,
          item.port,
          item.name,
          item.connectionFields,
          item.environmentEdit?.revision
        ])
      );
      options.push({
        id,
        directory,
        engine,
        variant,
        status,
        canCreate: !limited && !conflict && !variant && supported.includes(engine),
        actions,
        requirementIds: matching.map(item => item.id),
        evidence: [...new Set((conflict ? evidence : matching).map(item => item.source))]
      });
    }
  }
  return { options, limited };
}
