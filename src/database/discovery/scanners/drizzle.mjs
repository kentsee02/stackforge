import { drizzleConfig } from '../../migrations/drizzle-config.mjs';
import { boundedPort, connection, databaseName, ports, projectText, validHost } from '../shared.mjs';

export async function scanDrizzleDatabase({
  folder,
  directory,
  files,
  dependencies,
  environmentEntries,
  add,
  includeConnections,
  setConnection
}) {
  if (typeof dependencies['drizzle-kit'] !== 'string') return;
  const drizzle = await drizzleConfig(folder, files, projectText);
  if (!drizzle) return;
  const { file, variable } = drizzle;
  const hosted = drizzle.engine === 'turso';
  const definitions = key =>
    key
      ? environmentEntries
          .filter(([name, values]) => !name.endsWith('.env.example') && Object.hasOwn(values, key))
          .map(([name, values]) => [name, values[key]])
      : [];
  const defined = !hosted || includeConnections ? definitions(variable) : [];
  const tokens = hosted && includeConnections ? definitions(drizzle.tokenVariable) : [];
  const fields = Object.entries(drizzle.connectionFields ?? {})
    .filter(([name]) => !['options', 'ssl'].includes(name))
    .map(([name, field]) => {
      const sources = definitions(field.variable);
      if (field.variable && Object.hasOwn(process.env, field.variable))
        sources.push(['Process environment', process.env[field.variable]]);
      return {
        name,
        value: field.variable ? sources[0]?.[1] : field.value,
        sources,
        variable: field.variable
      };
    });
  if (!hosted && variable && Object.hasOwn(process.env, variable))
    defined.push(['Process environment', process.env[variable]]);
  const sources = [defined, tokens, ...fields.map(field => field.sources)];
  const environmentConflict =
    sources.some(rows => new Set(rows.map(([, value]) => value)).size > 1) ||
    Boolean(!hosted && (variable || fields.some(field => field.variable)) && process.env.DOTENV_CONFIG_PATH);
  const value = drizzle.sqliteFile ?? drizzle.hostedUrl ?? drizzle.connectionUrl ?? defined[0]?.[1];
  const additionalEngine = { cockroach: 'postgres', singlestore: 'mysql', mssql: 'sqlserver' }[drizzle.engine];
  const engine = hosted ? 'sqlite' : (additionalEngine ?? drizzle.engine ?? 'postgres');
  const variant = hosted ? 'turso' : additionalEngine && drizzle.engine !== 'mssql' ? drizzle.engine : undefined;
  const provided = Object.fromEntries(fields.map(({ name, value }) => [name, value]));
  const { host, name } = provided;
  const port =
    provided.port === undefined
      ? drizzle.engine === 'cockroach'
        ? 26257
        : ports[engine]
      : boundedPort(provided.port);
  const parsed = hosted
    ? { engine, status: 'declared' }
    : fields.length
      ? typeof host === 'string' && validHost(host) && databaseName.test(name ?? '') && port
        ? { engine, host, port, name, status: 'configured' }
        : { engine, status: 'missing' }
      : engine === 'sqlite'
        ? {
            engine,
            ...(value && { path: value.replace(/^file:/i, '') }),
            status: value ? 'configured' : 'missing'
          }
        : connection(value, engine);
  if (
    drizzle.engine === 'cockroach' &&
    parsed.status === 'configured' &&
    !fields.length &&
    !URL.parse(value)?.port
  )
    parsed.port = 26257;
  const state =
    !hosted && (environmentConflict || parsed.engine !== engine) ? { engine, status: 'ambiguous' } : parsed;
  const id = add(directory, file, variable, {
    ...state,
    ...(variant && { variant }),
    orm: 'Drizzle',
    environmentVariable: variable,
    migrationAdapter: 'drizzle'
  });
  if (includeConnections && id)
    setConnection(id, {
      ...drizzle,
      value,
      environmentConflict,
      ...(hosted && { token: tokens[0]?.[1] }),
      ...(fields.length && { credentials: { user: provided.user, password: provided.password } }),
      environmentSources: [
        ...new Set(sources.flat().map(([name]) => name)),
        ...(environmentConflict && !hosted && process.env.DOTENV_CONFIG_PATH ? ['DOTENV_CONFIG_PATH'] : [])
      ]
    });
}
