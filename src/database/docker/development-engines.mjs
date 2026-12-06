import { randomBytes } from 'node:crypto';
import { databasePortOpen } from '../adapters/local.mjs';
import { databaseReady, databaseTransferCapabilities } from '../backup/docker-transfer.mjs';
import { mongoArchiveTarget, mongoRestoreAllowed } from '../backup/mongo-transfer.mjs';
import { redisArchiveTarget, redisRestoreAllowed } from '../backup/redis-transfer.mjs';
import { sqlServerArchiveTarget, sqlServerRestoreAllowed } from '../backup/sql-server-transfer.mjs';
import { databaseKey } from '../discovery/shared.mjs';
import { mongoDevelopment, mongoName, mongoPassword, mongoRoot } from './mongo-development.mjs';
import { mysqlMigrationScope } from './mysql-migration-scope.mjs';
import { redisAdminPassword, redisBootstrap, redisDevelopment, redisPassword } from './redis-development.mjs';
import { sqlServerDevelopment, sqlServerTerms } from './sql-server-development.mjs';

const mongoTmpfs = '/data/configdb';
const mongoTmpfsOptions = 'rw,size=16m,mode=1777';
const defaultChangedError = 'The development database container or volume could not be verified.';

function createDefaultArchiveTarget({ engine, record, verified, verify, cli, endpoints, changed }) {
  return {
    engine,
    name: record.name,
    container: { id: verified.container, status: verified.status },
    endpoints,
    async command(program, args, options) {
      const { container } = await verify();
      if (program !== 'docker' || args[0] !== 'exec' || args[args[1] === '-i' ? 2 : 1] !== container)
        throw new Error(changed);
      return cli(args, options);
    }
  };
}

function createRelationalClient({
  strategy,
  cli,
  record,
  target,
  verify,
  user,
  host,
  changed,
  databasePassword,
  migrationScopeExtras,
  validateCommand
}) {
  return {
    async migrationScope() {
      const latest = await verify();
      if (latest.status !== 'running' || !latest.publishedOnLoopback) {
        throw Object.assign(new Error('Start the project database before preparing a migration.'), {
          code: 'container-stopped'
        });
      }
      const scope = { cli, container: latest.container, port: strategy.port, verify };
      return { ...scope, ...migrationScopeExtras(latest) };
    },
    async credentials() {
      const latest = await verify();
      if (latest.status !== 'running' || !latest.publishedOnLoopback) {
        throw Object.assign(new Error('Start the project database before preparing a migration.'), {
          code: 'container-stopped'
        });
      }
      return { user, password: await databasePassword(cli, latest.container, record) };
    },
    async installation(probe = databasePortOpen) {
      const serviceStatus = target.status === 'running' ? 'running' : 'stopped';
      const version =
        serviceStatus === 'running'
          ? await cli(['exec', target.container, strategy.cli, '--version']).catch(error => {
              if (error.name === 'AbortError') throw error;
              return '';
            })
          : '';
      return {
        kind: 'project-docker',
        serviceStatus,
        clientVersion: /\b\d+\.\d+(?:\.\d+)?\b/.exec(version)?.[0],
        portOpen:
          serviceStatus === 'running' && Boolean(target.publishedOnLoopback) && (await probe(host, record.port))
      };
    },
    async command(program, args, options) {
      const latest = await verify();
      if (latest.status !== 'running' || !latest.publishedOnLoopback) throw new Error('connection refused');
      const localArgs = validateCommand(program, args, record, host, changed);
      const { env, signal: _signal, ...io } = options;
      const extraEnv = Object.fromEntries(
        Object.entries(env).filter(([key]) =>
          /^(?:PGPASSWORD|PGCONNECT_TIMEOUT|PGOPTIONS|PGSSLMODE|PGGSSENCMODE|PGAPPNAME|MYSQL_PWD|LC_ALL)$/.test(
            key
          )
        )
      );
      return cli(
        [
          'exec',
          ...(io.input || io.inputFile ? ['-i'] : []),
          ...Object.keys(extraEnv).flatMap(key => ['-e', key]),
          latest.container,
          program,
          ...localArgs
        ],
        { ...io, extraEnv }
      );
    }
  };
}

export const developmentEngines = {
  postgres: {
    prefix: 'stackforge-pg-',
    image: 'docker.io/library/postgres:17',
    data: '/var/lib/postgresql/data',
    port: 5432,
    label: 'io.stackforge.development-postgres',
    password: 'POSTGRES_PASSWORD',
    cli: 'psql',
    scheme: 'postgresql',
    defaultHostPort: 55432,
    defaultPortKey: 'port',
    targetFlag: 'projectPostgres',
    createTimeout: 180000,
    startingStatus: 'starting',
    inspectFields: [],
    ignoreMount: () => false,
    validTmpfs: () => true,
    validName: () => true,
    catalog: record => record.name,
    querySuffix: () => '',
    historyEligible: () => true,
    historyExtra: () => ({}),
    summaryExtra: () => ({}),
    previewExtra: () => ({}),
    validateCreatePayload: () => {},
    async isReady(cli, record, target) {
      const result = await cli([
        'exec',
        target.container,
        'sh',
        '-c',
        'PGPASSWORD="$POSTGRES_PASSWORD" exec psql -XAtw -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT current_database()"'
      ]);
      return result.trim() === record.name;
    },
    archiveCapabilities: ({ cli, container, signal }) =>
      databaseTransferCapabilities({
        engine: 'postgres',
        container,
        command: (_, args, options) => cli(args, options),
        signal
      }),
    verifyArchive: async () => {},
    async createArchiveTarget(context) {
      const verified = await context.verify();
      return createDefaultArchiveTarget({ ...context, engine: 'postgres', verified });
    },
    createClient(context) {
      const { cli, changed } = context;
      return createRelationalClient({
        ...context,
        strategy: developmentEngines.postgres,
        migrationScopeExtras: latest => ({
          async cancel(application) {
            if (!/^stackforge_migration_[a-f\d]{24}$/.test(application)) throw new Error(changed);
            const sql = `SELECT pg_terminate_backend(pid, 3000) FROM pg_stat_activity
              WHERE datname = current_database() AND usename = current_user AND pid <> pg_backend_pid()
              AND backend_type = 'client backend' AND application_name = '${application}';`;
            await cli(
              [
                'exec',
                latest.container,
                'sh',
                '-c',
                'PGPASSWORD="$POSTGRES_PASSWORD" exec psql -XAtw -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -c "$1"',
                'stackforge',
                sql
              ],
              { signal: null, timeout: 8000 }
            );
          }
        }),
        validateCommand(program, args, currentRecord, host, errorMessage) {
          const localArgs = [...args];
          const targetPort = args.indexOf('-p') + 1;
          const targetHost = args.indexOf('-h') + 1;
          const database = args[args.indexOf('-d') + 1];
          if (
            !['psql', 'pg_dump', 'pg_restore'].includes(program) ||
            !targetPort ||
            !targetHost ||
            args[targetHost] !== host ||
            args[targetPort] !== String(currentRecord.port) ||
            (database !== currentRecord.name && (program !== 'psql' || database !== 'postgres'))
          )
            throw new Error(errorMessage);
          localArgs[targetPort] = '5432';
          return localArgs;
        }
      });
    },
    containerSpec(record, user) {
      return {
        variables: ['POSTGRES_DB=' + record.name, 'POSTGRES_USER=' + user, 'POSTGRES_PASSWORD'],
        extraEnv: { POSTGRES_PASSWORD: randomBytes(24).toString('hex') },
        dockerFlags: [],
        commandArgs: []
      };
    },
    initialize: async () => {}
  },

  mysql: {
    prefix: 'stackforge-mysql-',
    image: 'docker.io/library/mysql:8.4',
    data: '/var/lib/mysql',
    port: 3306,
    label: 'io.stackforge.development-mysql',
    password: 'MYSQL_PASSWORD',
    cli: 'mysql',
    scheme: 'mysql',
    defaultHostPort: 53306,
    defaultPortKey: 'mysqlPort',
    targetFlag: 'projectMysql',
    createTimeout: 180000,
    startingStatus: 'starting',
    inspectFields: [],
    ignoreMount: () => false,
    validTmpfs: () => true,
    validName: () => true,
    catalog: record => record.name,
    querySuffix: () => '',
    historyEligible: () => true,
    historyExtra: () => ({}),
    summaryExtra: () => ({}),
    previewExtra: () => ({}),
    validateCreatePayload: () => {},
    isReady: (cli, _record, target) =>
      databaseReady({
        engine: 'mysql',
        container: target.container,
        command: (_, args, options) => cli(args, options)
      }),
    archiveCapabilities: ({ cli, container, signal }) =>
      databaseTransferCapabilities({
        engine: 'mysql',
        container,
        command: (_, args, options) => cli(args, options),
        signal
      }),
    verifyArchive: async () => {},
    async createArchiveTarget(context) {
      const verified = await context.verify();
      return createDefaultArchiveTarget({ ...context, engine: 'mysql', verified });
    },
    createClient(context) {
      const { cli, record, user } = context;
      return createRelationalClient({
        ...context,
        strategy: developmentEngines.mysql,
        migrationScopeExtras: latest => mysqlMigrationScope(cli, latest.container, record.name, user),
        validateCommand(program, args, currentRecord, host, errorMessage) {
          const localArgs = [...args];
          const targetPort = args.indexOf('--port=' + currentRecord.port);
          const database =
            program === 'mysqldump'
              ? args[args.indexOf('--') + 1]
              : args.find(arg => arg.startsWith('--database='))?.slice(11);
          if (
            !['mysql', 'mysqldump'].includes(program) ||
            targetPort < 0 ||
            !args.includes('--host=' + host) ||
            database !== currentRecord.name
          )
            throw new Error(errorMessage);
          localArgs[targetPort] = '--port=3306';
          return localArgs;
        }
      });
    },
    containerSpec(record, user) {
      return {
        variables: [
          'MYSQL_DATABASE=' + record.name,
          'MYSQL_USER=' + user,
          'MYSQL_PASSWORD',
          'MYSQL_ROOT_PASSWORD',
          'MYSQL_ROOT_HOST=localhost'
        ],
        extraEnv: {
          MYSQL_PASSWORD: randomBytes(24).toString('hex'),
          MYSQL_ROOT_PASSWORD: randomBytes(24).toString('hex')
        },
        dockerFlags: [],
        commandArgs: ['--log-bin-trust-function-creators=ON']
      };
    },
    initialize: async () => {}
  },

  sqlserver: {
    prefix: 'stackforge-sqlserver-',
    image: 'mcr.microsoft.com/mssql/server:2022-latest',
    data: '/var/opt/mssql',
    port: 1433,
    label: 'io.stackforge.development-sqlserver',
    password: 'MSSQL_SA_PASSWORD',
    defaultHostPort: 51433,
    defaultPortKey: 'sqlServerPort',
    targetFlag: 'projectSqlServer',
    createTimeout: 360000,
    startingStatus: 'incomplete',
    inspectFields: [],
    ignoreMount: () => false,
    validTmpfs: () => true,
    validName: name => !['master', 'tempdb', 'msdb', 'model'].includes(name),
    catalog: record => record.name,
    querySuffix: () => '',
    historyEligible: record => Boolean(record.sqlDatabase),
    historyExtra: record => ({ directory: record.directory }),
    summaryExtra: () => ({}),
    previewExtra: () => ({ terms: sqlServerTerms }),
    validateCreatePayload(payload) {
      if (payload.acceptTerms !== true)
        throw new Error('Accept the SQL Server Developer license terms before creating the database.');
    },
    async isReady(cli, record, target) {
      return Boolean(record.sqlDatabase && (await sqlServerDevelopment(cli, target.container, record).identity()));
    },
    async archiveCapabilities({ cli, container, record }) {
      return { backup: true, restore: await sqlServerRestoreAllowed(cli, container, record) };
    },
    async verifyArchive({ cli, container, record }) {
      if (!record.sqlDatabase) throw new Error(defaultChangedError);
      await sqlServerDevelopment(cli, container, record).identity();
    },
    async createArchiveTarget({ cli, record, daemon, verify, signal, endpoints, beginWrite, updateRecord }) {
      const adapter = await sqlServerArchiveTarget({
        cli,
        record,
        verify,
        signal,
        identity: databaseKey(daemon, record.container, record.created, record.sqlDatabase),
        beginWrite,
        updateIdentity: async sqlDatabase => {
          if (sqlDatabase === record.sqlDatabase) return;
          await updateRecord({ ...record, sqlDatabase });
        }
      });
      return { ...adapter, endpoints };
    },
    createClient({ cli, target, verify, getRecord }) {
      async function checked() {
        const latest = await verify();
        if (latest.status !== 'running' || !latest.publishedOnLoopback)
          throw Object.assign(new Error('Start the project database before preparing a migration.'), {
            code: 'container-stopped'
          });
        const sql = sqlServerDevelopment(cli, latest.container, getRecord());
        await sql.identity();
        return sql;
      }
      return {
        async sqlServerQuery(sql, options) {
          return (await checked()).query(sql, options);
        },
        async migrationScope() {
          return { ...(await checked()), container: target.container, verify: checked };
        }
      };
    },
    containerSpec() {
      return {
        variables: ['ACCEPT_EULA=Y', 'MSSQL_PID=Developer', 'MSSQL_SA_PASSWORD'],
        extraEnv: { MSSQL_SA_PASSWORD: 'Aa1!' + randomBytes(24).toString('hex') },
        dockerFlags: [],
        commandArgs: []
      };
    },
    async initialize(cli, container, record, signal, persistRecord) {
      const sqlDatabase = await sqlServerDevelopment(cli, container, record).initialize(signal);
      if (!record.sqlDatabase) await persistRecord({ ...record, sqlDatabase });
    }
  },

  mongodb: {
    prefix: 'stackforge-mongo-',
    image: 'docker.io/library/mongo:8.0',
    data: '/data/db',
    port: 27017,
    label: 'io.stackforge.development-mongodb',
    password: mongoPassword,
    scheme: 'mongodb',
    defaultHostPort: 57017,
    defaultPortKey: 'mongoPort',
    createTimeout: 180000,
    startingStatus: 'incomplete',
    inspectFields: ['.HostConfig.Tmpfs'],
    ignoreMount: item => item.Type === 'tmpfs' && item.Destination === mongoTmpfs,
    validTmpfs: tmpfs => Object.keys(tmpfs ?? {}).length === 1 && tmpfs[mongoTmpfs] === mongoTmpfsOptions,
    validName: name => mongoName(name),
    catalog: record => record.name,
    querySuffix: record => '?authSource=' + record.name,
    historyEligible: () => false,
    historyExtra: () => ({}),
    summaryExtra: () => ({}),
    previewExtra: () => ({}),
    validateCreatePayload: () => {},
    async isReady(cli, record, target) {
      return Boolean(record.mongoDatabase && (await mongoDevelopment(cli, target.container, record).identity()));
    },
    async archiveCapabilities({ cli, container, record }) {
      return { backup: true, restore: await mongoRestoreAllowed(cli, container, record) };
    },
    async verifyArchive({ cli, container, record }) {
      if (!record.mongoDatabase) throw new Error(defaultChangedError);
      await mongoDevelopment(cli, container, record).identity();
    },
    async createArchiveTarget({ cli, record, daemon, verify, signal, endpoints, beginWrite }) {
      const adapter = await mongoArchiveTarget({
        cli,
        record,
        verify,
        signal,
        identity: databaseKey(daemon, record.container, record.created, record.mongoDatabase),
        beginWrite
      });
      return { ...adapter, endpoints };
    },
    containerSpec() {
      return {
        variables: ['MONGO_INITDB_ROOT_USERNAME=' + mongoRoot, 'MONGO_INITDB_ROOT_PASSWORD', mongoPassword],
        extraEnv: {
          [mongoPassword]: randomBytes(24).toString('hex'),
          MONGO_INITDB_ROOT_PASSWORD: randomBytes(24).toString('hex')
        },
        dockerFlags: ['--tmpfs', mongoTmpfs + ':' + mongoTmpfsOptions],
        commandArgs: []
      };
    },
    async initialize(cli, container, record, signal, persistRecord) {
      const mongoDatabase = await mongoDevelopment(cli, container, record).initialize(signal);
      if (!record.mongoDatabase) await persistRecord({ ...record, mongoDatabase });
    }
  },

  redis: {
    prefix: 'stackforge-redis-',
    image: 'docker.io/library/redis:8.0',
    data: '/data',
    port: 6379,
    label: 'io.stackforge.development-redis',
    password: redisPassword,
    scheme: 'redis',
    defaultHostPort: 56379,
    defaultPortKey: 'redisPort',
    createTimeout: 180000,
    startingStatus: 'incomplete',
    inspectFields: [],
    ignoreMount: () => false,
    validTmpfs: () => true,
    validName: () => true,
    catalog: () => '0',
    querySuffix: () => '',
    historyEligible: () => false,
    historyExtra: () => ({}),
    summaryExtra: () => ({ catalog: '0' }),
    previewExtra: () => ({ catalog: '0' }),
    validateCreatePayload: () => {},
    isReady: (cli, record, target) => redisDevelopment(cli, target.container, record).verify(),
    async archiveCapabilities({ cli, container }) {
      return { backup: true, restore: await redisRestoreAllowed(cli, container) };
    },
    verifyArchive: ({ cli, container, record }) => redisDevelopment(cli, container, record).verify(),
    async createArchiveTarget({ cli, record, daemon, verify, signal, endpoints, beginWrite }) {
      const adapter = await redisArchiveTarget({
        cli,
        record,
        verify,
        signal,
        identity: databaseKey(daemon, record.container, record.created, record.key),
        beginWrite
      });
      return { ...adapter, endpoints };
    },
    containerSpec(record) {
      return {
        variables: [redisPassword, redisAdminPassword, 'STACKFORGE_REDIS_OWNER=' + record.key],
        extraEnv: {
          [redisPassword]: randomBytes(24).toString('hex'),
          [redisAdminPassword]: randomBytes(24).toString('hex')
        },
        dockerFlags: ['--entrypoint', 'sh'],
        commandArgs: ['-ec', redisBootstrap]
      };
    },
    initialize: (cli, container, record, signal) => redisDevelopment(cli, container, record).wait(signal)
  }
};

export const developmentEngineNames = Object.keys(developmentEngines);
export const engineOf = record => record.engine ?? 'postgres';
export const strategyOf = engineOrRecord => {
  const engine = typeof engineOrRecord === 'string' ? engineOrRecord : engineOf(engineOrRecord);
  return Object.hasOwn(developmentEngines, engine) ? developmentEngines[engine] : undefined;
};
export const validDevelopmentName = (name, engine) => {
  const strategy = engine ? strategyOf(engine) : undefined;
  return (
    typeof name === 'string' &&
    /^[a-z][a-z\d_]{0,62}$/.test(name) &&
    !['postgres', 'template0', 'template1', 'mysql', 'information_schema', 'performance_schema', 'sys'].includes(
      name
    ) &&
    (!strategy || strategy.validName(name))
  );
};
