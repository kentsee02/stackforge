import { dirname, join, resolve } from 'node:path';
import { lstat, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { run } from '../../platform/process.mjs';
import { projectPathKey } from '../../platform/paths.mjs';
import { nativeDatabaseEnvironment, nativeVersionFamily } from './toolchain.mjs';

export const nativeHost = '127.0.0.1';
export const nativeUser = 'stackforge';
export const nativeAdmin = 'stackforge_admin';
export const nativeIdentityChanged = 'Could not verify the project native database instance.';
export const nativeCatalogName = name =>
  typeof name === 'string' &&
  /^[a-z][a-z\d_]{0,62}$/.test(name) &&
  !['postgres', 'template0', 'template1', 'mysql', 'information_schema', 'performance_schema', 'sys'].includes(
    name
  );
const password = /^[a-f\d]{48}$/;

function checkedOptions({ toolchain, name, port, credentials }) {
  if (
    toolchain?.status !== 'ready' ||
    !nativeCatalogName(name) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !password.test(credentials?.admin ?? '') ||
    !password.test(credentials?.application ?? '')
  )
    throw new Error(nativeIdentityChanged);
}

function isProcessRunning(pid) {
  if (!pid) return false;
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

export function nativePostgres({ command = run, toolchain, data, name, port, credentials, signal }) {
  checkedOptions({ toolchain, name, port, credentials });
  const base = nativeDatabaseEnvironment();
  const { programs } = toolchain;
  const query = async (
    sql,
    { database = 'postgres', user = nativeAdmin, secret = credentials.admin, operationSignal = signal } = {}
  ) =>
    (
      await command(
        programs.client,
        [
          '-X',
          '-w',
          '-qAt',
          '-F',
          '\t',
          '-v',
          'ON_ERROR_STOP=1',
          '-h',
          nativeHost,
          '-p',
          String(port),
          '-U',
          user,
          '-d',
          database
        ],
        {
          env: { ...base, PGPASSWORD: secret, PGSSLMODE: 'disable', PGCONNECT_TIMEOUT: '3' },
          signal: operationSignal,
          timeout: 15000,
          stdoutOnly: true,
          input: Buffer.from(sql + '\n')
        }
      )
    ).trim();
  async function inspect(expected, operationSignal) {
    const output = await query(
      `SELECT system_identifier::text, current_setting('data_directory'), current_setting('port'),
      current_setting('listen_addresses'), current_setting('server_version_num'), pg_is_in_recovery() FROM pg_control_system();`,
      { operationSignal }
    );
    const [identity, directory, actualPort, address, version, recovery] = output.split('\t');
    if (
      !/^\d{1,20}$/.test(identity) ||
      (expected && expected !== identity) ||
      !directory ||
      projectPathKey(resolve(directory)) !== projectPathKey(data) ||
      actualPort !== String(port) ||
      address !== nativeHost ||
      !/^\d{5,6}$/.test(version) ||
      recovery !== 'f' ||
      Math.trunc(Number(version) / 10000) !== Number(toolchain.version.split('.')[0])
    )
      throw new Error(nativeIdentityChanged);
    return identity;
  }
  return {
    program: programs.server,
    args: ['-D', data, '-h', nativeHost, '-p', String(port), '-c', 'unix_socket_directories='],
    ...(process.platform === 'win32' && {
      windowsStart: {
        program: programs.control,
        args: [
          '-D',
          data,
          '-l',
          join(dirname(data), 'postgres.log'),
          '-o',
          `-h ${nativeHost} -p ${port} -c unix_socket_directories=`,
          '-w',
          '-t',
          '35',
          'start'
        ]
      }
    }),
    env: base,
    async initialize(privateFile) {
      await command(
        programs.initialize,
        [
          '-D',
          data,
          '--auth=scram-sha-256',
          '--username=' + nativeAdmin,
          '--pwfile=' + privateFile,
          '--encoding=UTF8',
          '--locale=C'
        ],
        { env: base, signal, timeout: 180000 }
      );
    },
    inspect,
    async configure(identity) {
      if ((await inspect(identity)) !== identity) throw new Error(nativeIdentityChanged);
      await query(`SELECT system_identifier::text = '${identity}' AND NOT pg_is_in_recovery() AS verified FROM pg_control_system() \\gset
        \\if :verified
        SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', '${nativeUser}', '${credentials.application}')
        WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${nativeUser}')
        \\gexec
        GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO ${nativeUser};
        SELECT format('CREATE DATABASE %I OWNER %I', '${name}', '${nativeUser}')
        WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${name}')
        \\gexec
        \\else
        SELECT 1/0;
        \\endif`);
      const owns = await query(`SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '${name}';`);
      if (owns !== nativeUser) throw new Error(nativeIdentityChanged);
      await query(`GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO ${nativeUser};`, {
        database: name
      });
      if (
        (await query('SELECT current_user;', {
          database: name,
          user: nativeUser,
          secret: credentials.application
        })) !== nativeUser
      ) {
        throw new Error(nativeIdentityChanged);
      }
    },
    async stop(identity) {
      await inspect(identity, null);
      await command(programs.control, ['-D', data, '-m', 'fast', '-w', '-t', '25', 'stop'], {
        env: base,
        timeout: 27000
      });
    }
  };
}

export function nativeMysql({ command = run, toolchain, data, name, port, credentials, signal }) {
  checkedOptions({ toolchain, name, port, credentials });
  const base = { ...nativeDatabaseEnvironment(), MYSQL_TEST_LOGIN_FILE: join(data, 'stackforge-unused-login') };
  const { programs } = toolchain;
  const paths = ['--basedir=' + dirname(toolchain.directory), '--datadir=' + data];
  const connection = [
    '--no-defaults',
    '--protocol=TCP',
    '--host=' + nativeHost,
    '--port=' + port,
    '--connect-timeout=3',
    '--ssl-mode=VERIFY_CA',
    '--ssl-ca=' + join(data, 'ca.pem')
  ];
  /** @param {string} sql @param {{ database?: string, user?: string, secret?: string, operationSignal?: AbortSignal }} [options] */
  const query = async (
    sql,
    { database, user = nativeAdmin, secret = credentials.admin, operationSignal = signal } = {}
  ) =>
    (
      await command(
        programs.client,
        [
          ...connection,
          '--batch',
          '--raw',
          '--skip-column-names',
          '--skip-reconnect',
          '--local-infile=0',
          '--user=' + user,
          ...(database ? ['--database=' + database] : [])
        ],
        {
          env: { ...base, MYSQL_PWD: secret },
          signal: operationSignal,
          timeout: 15000,
          stdoutOnly: true,
          input: Buffer.from(sql + '\n')
        }
      )
    ).trim();
  async function inspect(expected, operationSignal) {
    const output = await query(
      'SELECT @@server_uuid, @@datadir, @@port, @@bind_address, VERSION(), @@global.read_only;',
      { operationSignal }
    );
    const [identity, directory, actualPort, address, version, readOnly] = output.split('\t');
    if (
      !/^[a-f\d-]{36}$/i.test(identity) ||
      (expected && expected !== identity) ||
      !directory ||
      projectPathKey(resolve(directory)) !== projectPathKey(data) ||
      actualPort !== String(port) ||
      address !== nativeHost ||
      nativeVersionFamily('mysql', version) !== nativeVersionFamily('mysql', toolchain.version) ||
      readOnly !== '0'
    )
      throw new Error(nativeIdentityChanged);
    return identity;
  }
  const account = user => `'${user}'@'${nativeHost}'`;
  const startupSql =
    [
      `ALTER USER 'root'@'localhost' IDENTIFIED BY '${credentials.admin}';`,
      `CREATE USER IF NOT EXISTS ${account(nativeAdmin)} IDENTIFIED BY '${credentials.admin}';`,
      `GRANT ALL PRIVILEGES ON *.* TO ${account(nativeAdmin)} WITH GRANT OPTION;`,
      `CREATE DATABASE IF NOT EXISTS \`${name}\`;`,
      `CREATE USER IF NOT EXISTS ${account(nativeUser)} IDENTIFIED BY '${credentials.application}';`,
      `GRANT ALL PRIVILEGES ON \`${name}\`.* TO ${account(nativeUser)};`
    ].join('\n') + '\n';
  return {
    program: programs.server,
    cwd: data,
    args: [
      '--no-defaults',
      ...paths,
      '--bind-address=' + nativeHost,
      '--port=' + port,
      '--skip-name-resolve',
      '--mysqlx=OFF',
      '--partial-revokes=ON',
      '--skip-log-bin',
      '--local-infile=OFF',
      '--secure-file-priv=NULL',
      '--pid-file=' + join(data, 'stackforge.pid'),
      '--log-error=' + join(data, 'stackforge-error.log'),
      ...(process.platform === 'linux' ? ['--socket=stackforge.sock'] : [])
    ],
    env: base,
    startupSql,
    async initialize() {
      await command(
        programs.server,
        ['--no-defaults', '--initialize', ...paths, ...(process.platform === 'win32' ? ['--console'] : [])],
        { env: base, signal, timeout: 240000 }
      );
    },
    inspect,
    async configure(identity) {
      await inspect(identity);
      if (
        (await query('SELECT CURRENT_USER();', {
          database: name,
          user: nativeUser,
          secret: credentials.application
        })) !==
        nativeUser + '@' + nativeHost
      ) {
        throw new Error(nativeIdentityChanged);
      }
    },
    async stop(identity) {
      await inspect(identity, null);
      const pidFile = join(data, 'stackforge.pid');
      let pid;
      if (process.platform === 'win32') {
        const content = (await readFile(pidFile, 'utf8')).trim();
        if (!/^\d{1,10}$/.test(content) || Number(content) < 1 || Number(content) > 0xffffffff)
          throw new Error(nativeIdentityChanged);
        pid = Number(content);
      }
      await command(programs.control, [...connection, '--user=' + nativeAdmin, 'shutdown'], {
        env: { ...base, MYSQL_PWD: credentials.admin },
        timeout: 27000
      });
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        try {
          await lstat(pidFile);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          if (!isProcessRunning(pid)) return;
        }
        await delay(250);
      }
      throw new Error('The native database is still stopping. Refresh its status before retrying.');
    }
  };
}
