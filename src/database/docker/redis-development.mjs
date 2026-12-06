import { setTimeout as delay } from 'node:timers/promises';

export const redisPassword = 'STACKFORGE_REDIS_PASSWORD';
export const redisAdminPassword = 'STACKFORGE_REDIS_ADMIN_PASSWORD';
export const redisSocket = '/tmp/stackforge-redis.sock';
export const redisOwnerFile = '/data/.stackforge-owner';
export const redisMemory = '256mb';
const changed = 'Could not verify the project Redis database.';

export const redisBootstrap = `
  owner=${redisOwnerFile}
  if [ ! -e "$owner" ] && [ ! -L "$owner" ]; then
    test -z "$(ls -A /data)"
    (umask 077; set -C; printf '%s' "$STACKFORGE_REDIS_OWNER" > "$owner")
  fi
  if [ ! -f "$owner" ] || [ -L "$owner" ] || [ "$(cat "$owner")" != "$STACKFORGE_REDIS_OWNER" ]; then exit 1; fi
  umask 077
  mkdir -p /run/stackforge
  admin=$(printf '%s' "$${redisAdminPassword}" | sha256sum)
  application=$(printf '%s' "$${redisPassword}" | sha256sum)
  printf 'user default off resetpass\nuser stackforge_admin on #%s ~* &* +@all\nuser stackforge on #%s ~* &* +@all -@admin -@dangerous +info\n' \
    "\${admin%% *}" "\${application%% *}" > /run/stackforge/redis.acl
  chown redis:redis /run/stackforge /run/stackforge/redis.acl
  exec docker-entrypoint.sh redis-server --dir /data --dbfilename dump.rdb --appendonly no --save 60 1 \
    --databases 1 --maxmemory ${redisMemory} --maxmemory-policy noeviction --bind 0.0.0.0 --protected-mode yes \
    --aclfile /run/stackforge/redis.acl --unixsocket ${redisSocket} --unixsocketperm 700`;

export function redisCli(cli, container, owned = true) {
  const cliArgs = ['redis-cli', '-e', '--raw', '-D', '', '-s', redisSocket];
  const command = owned
    ? [
        'sh',
        '-ec',
        `REDISCLI_AUTH="$${redisAdminPassword}" exec "$@"`,
        'stackforge',
        ...cliArgs,
        '--user',
        'stackforge_admin'
      ]
    : cliArgs;
  return (args, options = {}) =>
    cli(['exec', ...(options.input ? ['-i'] : []), container, ...command, ...args], options);
}

export function redisDevelopment(cli, container, record) {
  const query = redisCli(cli, container);
  async function verify() {
    try {
      const owner = await cli([
        'exec',
        container,
        'sh',
        '-ec',
        'test -f "$1" && test ! -L "$1" && cat "$1"',
        'stackforge',
        redisOwnerFile
      ]);
      if (
        owner !== record.key ||
        (await query(['PING'])) !== 'PONG' ||
        (await query(['CONFIG', 'GET', 'databases'])) !== 'databases\n1'
      )
        throw new Error(changed);
      return true;
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      throw new Error(changed);
    }
  }
  return { verify, wait: signal => waitForRedis(verify, signal) };
}

export async function waitForRedis(probe, signal) {
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      if (await probe()) return;
    } catch (error) {
      if (error.name === 'AbortError') throw error;
    }
    if (Date.now() >= deadline)
      throw new Error('Redis did not become ready. Check the Docker container and retry.');
    await delay(400, undefined, { signal });
  }
}
