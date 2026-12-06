import { dotnetJson } from '../../../workspace/repository/project-detection.mjs';
import { adoFields, dotnetConnectionEntries } from '../../dotnet-discovery.mjs';
import { boundedPort, databaseName, placeholder, ports, validHost } from '../shared.mjs';

export function scanDotnetSettings({ file, text, directory, dotnet, add, includeConnections, setConnection }) {
  const soleProvider = dotnet.engines.size === 1 ? [...dotnet.engines][0] : undefined;
  for (const { key, value, section } of dotnetConnectionEntries(dotnetJson(text))) {
    if (section && !value?.trim()) {
      add(directory, file, key, { engine: soleProvider, status: 'missing' });
      continue;
    }
    const fields = adoFields(value);
    if (!fields) continue;
    const endpoint = fields.host ?? fields.server ?? fields['data source'] ?? fields.address;
    const name = fields.database ?? fields['initial catalog'];
    if (
      dotnet.engines.has('sqlite') &&
      endpoint === fields['data source'] &&
      !name &&
      /\.(?:db|sqlite3?)$/i.test(endpoint ?? '')
    ) {
      add(directory, file, key, { engine: 'sqlite', path: endpoint, status: 'configured' });
      continue;
    }
    if (!endpoint || (!section && !name)) continue;
    const localdb = /^\(localdb\)\\[\w.-]+$/i.test(endpoint);
    const sqlServer =
      localdb ||
      (!fields.host && (fields['integrated security'] || fields['initial catalog'] || fields.trusted_connection));
    const engine = sqlServer
      ? 'sqlserver'
      : ['postgres', 'mysql', 'sqlserver'].includes(soleProvider)
        ? soleProvider
        : fields.host
          ? 'postgres'
          : section
            ? 'sqlserver'
            : undefined;
    if (!engine) continue;
    const address = engine === 'sqlserver' ? endpoint.replace(/^tcp:/i, '') : endpoint;
    const [host, explicitPort] = address.toLowerCase().split(',');
    const port = boundedPort(fields.port ?? explicitPort ?? ports[engine]);
    const knownSqlServerEndpoint =
      engine === 'sqlserver' &&
      !localdb &&
      validHost(host) &&
      name &&
      databaseName.test(name) &&
      !placeholder.test(name) &&
      port;
    const status = localdb
      ? 'unverified'
      : placeholder.test(value)
        ? 'placeholder'
        : !name
          ? 'missing'
          : validHost(host) && databaseName.test(name) && port
            ? 'configured'
            : 'ambiguous';
    const id = add(directory, file, key, {
      engine,
      status,
      ...((status === 'configured' || (status === 'placeholder' && knownSqlServerEndpoint)) && {
        host,
        name,
        port
      })
    });
    if (
      includeConnections &&
      id &&
      engine === 'sqlserver' &&
      status === 'configured' &&
      !/[{}"'\r\n]/.test(value)
    ) {
      setConnection(id, {
        sqlServerAuth: {
          user: fields['user id'] ?? fields.uid ?? fields.user,
          password: fields.password ?? fields.pwd,
          integrated: /^(?:true|yes|sspi)$/i.test(fields['integrated security'] ?? fields.trusted_connection ?? '')
        }
      });
    }
    if (
      includeConnections &&
      id &&
      engine === 'postgres' &&
      status === 'configured' &&
      fields.host?.toLowerCase() === host &&
      Object.keys(fields).every(field => /^(?:host|port|database|username|password|ssl ?mode)$/.test(field)) &&
      !(fields.sslmode && fields['ssl mode'])
    ) {
      setConnection(id, {
        postgresHistoryAuth: {
          user: fields.username,
          password: fields.password ?? '',
          sslmode: (fields.sslmode ?? fields['ssl mode'] ?? 'prefer').toLowerCase()
        }
      });
    }
  }
}
