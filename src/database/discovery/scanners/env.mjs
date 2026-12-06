import {
  clean,
  connection,
  databaseName,
  engines,
  placeholder,
  ports,
  validHost,
  boundedPort
} from '../shared.mjs';

const connectionKey =
  /^(?:[A-Z0-9]+_)*(?:DATABASE_URL|DIRECT_URL|DB_URL|REDIS_(?:URI|URL)|MONGO(?:DB)?_(?:URI|URL))$/i;

export function scanEnvironmentVariables({ directory, env, add, includeConnections, setConnection }) {
  for (const [file, envValues] of env) {
    const template = file === '.env.example';
    for (const [key, value] of Object.entries(envValues)) {
      if (!connectionKey.test(key)) continue;
      const provider = clean(
        envValues.DB_CONNECTION ?? envValues.DB_DRIVER ?? envValues.DATABASE_ENGINE
      ).toLowerCase();
      const inferred = /(?:^|_)MONGO(?:DB)?_(?:URI|URL)$/i.test(key)
        ? 'mongodb'
        : /(?:^|_)REDIS_(?:URI|URL)$/i.test(key)
          ? 'redis'
          : engines[provider];
      const id = add(directory, file, key, {
        ...connection(value, inferred, template),
        ...(!template && { environmentVariable: key, environmentFile: file })
      });
      if (includeConnections && id && !template) setConnection(id, { value });
    }
    const engine =
      engines[clean(envValues.DB_CONNECTION ?? envValues.DB_DRIVER ?? envValues.DATABASE_ENGINE).toLowerCase()];
    if (engine) {
      const name = clean(envValues.DB_DATABASE ?? envValues.DB_NAME);
      const host = clean(envValues.DB_HOST).toLowerCase();
      const port = envValues.DB_PORT ? boundedPort(envValues.DB_PORT) : ports[engine];
      const target =
        engine === 'sqlite'
          ? { path: name }
          : validHost(host) && port && databaseName.test(name)
            ? { host, port, name }
            : {};
      const status =
        template || placeholder.test(host + name)
          ? 'placeholder'
          : !name || (engine !== 'sqlite' && !host)
            ? 'missing'
            : Object.keys(target).length
              ? 'configured'
              : 'ambiguous';
      add(directory, file, 'DB_CONNECTION', { engine, status, ...(status === 'configured' && target) });
    }
  }
}
