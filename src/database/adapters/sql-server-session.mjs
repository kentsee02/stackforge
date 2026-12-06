import { run } from '../../platform/process.mjs';

const validUser = /^[a-zA-Z0-9_][a-zA-Z0-9_.@\\-]{0,127}$/;
export const sqlServerRecoveryHint =
  'Use a verified project-owned SQL Server instance for backup and restore in StackForge.';

export function sqlServerAuth(credential) {
  if (credential?.integrated) return { integrated: true };
  const { user, password } = credential ?? {};
  if (
    validUser.test(user ?? '') &&
    typeof password === 'string' &&
    password &&
    password.length <= 1024 &&
    !/[\0\r\n]/.test(password)
  )
    return { user, password };
}

/** @param {{ host: string, port: number, name: string }} target @param {{ integrated?: boolean, user?: string, password?: string }} auth @param {string} sql @param {{ command?: typeof import('../../platform/process.mjs').run, signal?: AbortSignal, trustServerCertificate?: boolean, timeout?: number, disableScripting?: boolean }} [options] */
export async function queryLocalSqlServer(
  { host, port, name },
  auth,
  sql,
  { command = run, signal, trustServerCertificate = true, timeout = 15000, disableScripting = false } = {}
) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(?:OSQLPASSWORD$|SQLCMD)/i.test(key))
  );
  if (!auth.integrated) env.SQLCMDPASSWORD = auth.password;
  const address = host.includes(':') ? `[${host}]` : host;
  const args = [
    '-S',
    `tcp:${address},${port}`,
    '-d',
    name,
    '-l',
    '5',
    '-t',
    String(Math.max(1, Math.floor((timeout - 6000) / 1000))),
    ...(trustServerCertificate ? ['-C'] : ['-N']),
    '-b',
    '-h',
    '-1',
    '-W',
    '-s',
    '\t',
    // Windows ODBC sqlcmd ignores SQLCMDPASSWORD with -X1. SQLCMD startup variables are already removed above.
    ...(disableScripting ? ['-x', ...(auth.integrated ? ['-X1'] : []), '-r1', '-w', '4096', '-f', '65001'] : []),
    ...(auth.integrated ? ['-E'] : ['-U', auth.user]),
    '-Q',
    sql
  ];
  try {
    return (
      await command('sqlcmd', args, { env, signal, stdoutOnly: true, stdoutLimit: 768 * 1024, timeout })
    ).trim();
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    const message = error.message;
    const issue = /ENOENT|not recognized/i.test(message)
      ? 'client'
      : /Msg 51001,/.test(message)
        ? 'layout'
        : /operating system error|cannot open backup device/i.test(message)
          ? 'storage'
          : /cannot open database|database .* does not exist/i.test(message)
            ? 'database'
            : /login failed/i.test(message)
              ? 'authentication'
              : /permission .*denied|does not have permission/i.test(message)
                ? 'permission'
                : /SSL|TLS|certificate/i.test(message)
                  ? 'tls'
                  : /timeout|timed out|connection refused/i.test(message)
                    ? 'server'
                    : 'connection';
    throw Object.assign(new Error('Could not verify the SQL Server connection.'), { issue });
  }
}
