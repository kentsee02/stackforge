import { databaseKey } from '../discovery.mjs';
import { sqlServerArchiveTarget } from '../backup/sql-server-transfer.mjs';
import { dockerSession } from './development-database.mjs';
import { sqlServerDevelopment } from './sql-server-development.mjs';

const changed = 'Could not verify the project SQL Server database.';
const imageId = /^sha256:[a-f\d]{64}$/;
const officialDigest = /^mcr\.microsoft\.com\/mssql\/server@sha256:[a-f\d]{64}$/;

export async function composeSqlServerArchive({ command, signal, inspectTarget }) {
  const { cli: docker, daemon } = await dockerSession(command, signal);
  let writing = false;
  const cli = (args, options) => docker(args, writing ? { ...options, signal: null } : options);
  const pinnedCommand = (_, args, { env, ...options }) =>
    cli(args, {
      ...options,
      extraEnv: Object.fromEntries(
        Object.entries(env ?? {}).filter(([key]) =>
          /^(?:DB_[A-Z_]+|SQL_SERVER_ACCEPT_EULA|COMPOSE_PROJECT_NAME)$/.test(key)
        )
      )
    });
  const inspect = () => inspectTarget(pinnedCommand, writing ? null : signal);
  const initial = await inspect();
  const { databaseId: key, container, volumeIdentity, endpoints } = initial;
  if (
    !/^[a-f\d]{24}$/.test(key ?? '') ||
    container?.status !== 'running' ||
    !volumeIdentity ||
    !endpoints.length ||
    endpoints.some(item => item.host !== '127.0.0.1')
  )
    throw new Error(changed);
  await initial.verifyLauncher();
  const image = (await cli(['container', 'inspect', '--format', '{{.Image}}', container.id])).trim();
  if (!imageId.test(image)) throw new Error(changed);
  const digests = JSON.parse(await cli(['image', 'inspect', '--format', '{{json .RepoDigests}}', image]));
  if (!Array.isArray(digests) || !digests.some(value => officialDigest.test(value))) throw new Error(changed);

  const record = { key, name: 'app' };
  record.sqlDatabase = await sqlServerDevelopment(cli, container.id, record).identity();
  const identity = databaseKey(daemon, container.id, image, volumeIdentity, record.sqlDatabase);
  async function verify() {
    const current = await inspect();
    if (
      current.databaseId !== key ||
      current.container?.id !== container.id ||
      current.container.status !== 'running' ||
      current.volumeIdentity !== volumeIdentity ||
      JSON.stringify(current.endpoints) !== JSON.stringify(endpoints)
    )
      throw new Error(changed);
    await current.verifyLauncher();
    await current.recheckVolume();
    await sqlServerDevelopment(cli, container.id, record).identity();
    return { container: container.id };
  }
  const adapter = await sqlServerArchiveTarget({
    cli,
    record,
    identity,
    verify,
    signal,
    beginWrite: () => {
      writing = true;
    },
    updateIdentity: sqlDatabase => {
      record.sqlDatabase = sqlDatabase;
    }
  });
  return { ...adapter, endpoints };
}
