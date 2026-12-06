import { randomBytes } from 'node:crypto';
import { throwIfCancelled } from '../../platform/process.mjs';
import { redisCli, redisMemory, redisSocket, waitForRedis } from '../docker/redis-development.mjs';
import { backupLimit } from './docker-transfer.mjs';

const label = 'io.stackforge.redis-restore-check';
const limits = 'Redis backup and restore support up to 2048 keys and 32 MiB of serialized key data.';
const unsupported =
  'Redis backup and restore require core key types and an instance without function libraries or search indexes.';
const empty = 'Redis restore requires a verified empty project instance.';
const rdb = Buffer.from('REDIS');
const maxKeys = 2048;
const packetLimit = 32 * 1024 * 1024;
const containerId = /^[a-f\d]{64}$/;

// The inventory compares key identities, Redis types and absolute expiration times.
// DUMP's byte layout can vary with internal encodings, so it is used for transport only.
const collect = `
  if redis.call('DBSIZE') > ${maxKeys} then return redis.error_reply('StackForge key limit') end
  local rows = {}
  local size = 0
  local supported = {string=true, list=true, hash=true, set=true, zset=true, stream=true}
  for _, key in ipairs(redis.call('KEYS', '*')) do
    local expires = redis.call('PEXPIRETIME', key)
    if expires ~= -2 then
      expires = math.max(0, expires)
      if expires > 9999999999999 then return redis.error_reply('StackForge expiration limit') end
      local kind = redis.call('TYPE', key).ok
      if not supported[kind] then return redis.error_reply('StackForge unsupported key type') end
      local row
      if ARGV[1] == 'payload' then
        local value = redis.call('DUMP', key)
        row = struct.pack('>I4I4', #key, #value) .. string.format('%013.0f', expires) .. key .. value
      else
        row = redis.sha1hex(key) .. '|' .. kind .. '|' .. string.format('%.0f', expires) .. '\\n'
      end
      size = size + #row
      if size > ${packetLimit} then return redis.error_reply('StackForge byte limit') end
      rows[#rows + 1] = row
    end
  end
  return table.concat(rows)`;

// Redis executes the empty check and writes together. A failed RESTORE rolls back all
// keys inserted by this script before other clients can observe the database again.
const install = `
  if redis.call('DBSIZE') ~= 0 then return redis.error_reply('StackForge target occupied') end
  local packet = ARGV[1]
  local keys = {}
  local offset = 1
  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
  local function failure()
    for _, key in ipairs(keys) do redis.call('DEL', key) end
    return redis.error_reply('StackForge restore failed')
  end
  if #packet > ${packetLimit} then return failure() end
  while offset <= #packet do
    if offset + 20 > #packet or #keys >= ${maxKeys} then return failure() end
    local keySize, valueSize, cursor = struct.unpack('>I4I4', packet, offset)
    local expires = tonumber(string.sub(packet, cursor, cursor + 12))
    local keyStart = cursor + 13
    local valueStart = keyStart + keySize
    local nextOffset = valueStart + valueSize
    if not expires or valueSize < 10 or nextOffset > #packet + 1 then return failure() end
    if expires == 0 or expires > now then
      local key = string.sub(packet, keyStart, valueStart - 1)
      local result = redis.pcall('RESTORE', key, expires, string.sub(packet, valueStart, nextOffset - 1), 'ABSTTL')
      if result.err then return failure() end
      keys[#keys + 1] = key
    end
    offset = nextOffset
  end
  return 'OK'`;

async function collectKeys(query, payload = false) {
  try {
    if (payload)
      return await query(['EVAL', collect, '0', 'payload'], { binaryLimit: packetLimit + 1, timeout: 45000 });
    const stdout = await query(['EVAL', collect, '0', 'inventory'], { stdoutLimit: maxKeys * 96, timeout: 45000 });
    const objects = stdout.trim().split('\n').filter(Boolean);
    if (objects.some(item => !/^[a-f\d]{40}\|[a-z-]+\|\d{1,13}$/.test(item))) throw new Error(limits);
    return { objects, count: objects.length };
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    if (error.code === 'OUTPUT_LIMIT' || /StackForge (?:key|byte|expiration) limit/.test(error.message))
      throw new Error(limits);
    if (/StackForge unsupported key type/.test(error.message)) throw new Error(unsupported);
    throw new Error('Could not read the Redis key inventory.');
  }
}

function compareInventory(expected, actual) {
  const now = Date.now();
  const live = rows =>
    rows
      .filter(row => {
        const deadline = Number(row.slice(row.lastIndexOf('|') + 1));
        return deadline === 0 || deadline > now;
      })
      .sort();
  return JSON.stringify(live(expected)) === JSON.stringify(live(actual));
}

async function verifyDataScope(query) {
  if (await query(['FUNCTION', 'LIST'])) throw new Error(unsupported);
  if ((await query(['COMMAND', 'INFO', 'FT._LIST'])).trim() && (await query(['FT._LIST'])))
    throw new Error(unsupported);
}

async function isolatedRedis(cli, image, data, signal, examine) {
  const nonce = randomBytes(16).toString('hex');
  const name = 'stackforge-redis-restore-' + nonce;
  try {
    const launch = `for n in $(seq 1 90); do
      if [ -f /data/ready ]; then
        exec redis-server --port 0 --unixsocket ${redisSocket} --unixsocketperm 700 --dir /data --dbfilename dump.rdb \
          --databases 1 --save '' --appendonly no --maxmemory ${redisMemory} --maxmemory-policy noeviction
      fi
      sleep 1
    done; exit 1`;
    const id = (
      await cli(
        [
          'run',
          '-d',
          '--pull=never',
          '--network',
          'none',
          '--name',
          name,
          '--label',
          label + '=' + nonce,
          '--memory',
          '512m',
          '--pids-limit',
          '128',
          '--cap-drop',
          'ALL',
          '--user',
          'redis',
          '--tmpfs',
          '/data:rw,size=96m,mode=1777',
          '--entrypoint',
          'sh',
          image,
          '-ec',
          launch
        ],
        { timeout: 30000 }
      )
    ).trim();
    if (!containerId.test(id)) throw new Error('Invalid Redis verifier container.');
    await cli(
      [
        'exec',
        '-i',
        id,
        'sh',
        '-ec',
        'umask 077; set -C; cat > /data/dump.rdb; redis-check-rdb /data/dump.rdb >/dev/null; touch /data/ready'
      ],
      { input: data, timeout: 45000 }
    );
    const query = redisCli(cli, id, false);
    await waitForRedis(async () => (await query(['PING'])) === 'PONG', signal);
    await verifyDataScope(query);
    return await examine(query);
  } catch (error) {
    if (error.name === 'AbortError' || [limits, unsupported].includes(error.message)) throw error;
    throw new Error('The Redis backup could not be loaded and verified in isolation.');
  } finally {
    try {
      const [id, owner] = (
        await cli(['container', 'inspect', '--format', '{{.Id}} {{index .Config.Labels "' + label + '"}}', name], {
          signal: null,
          timeout: 10000
        })
      )
        .trim()
        .split(' ');
      if (containerId.test(id) && owner === nonce)
        await cli(['container', 'rm', '-fv', id], { signal: null, timeout: 30000 });
    } catch {
      /* Only the identified verifier container can be removed. */
    }
  }
}

export async function redisRestoreAllowed(cli, container) {
  return (await redisCli(cli, container)(['DBSIZE'])) === '0';
}

export async function redisArchiveTarget({ cli, record, verify, identity, beginWrite, signal }) {
  const { container } = await verify();
  const query = redisCli(cli, container);
  const image = (await cli(['container', 'inspect', '--format', '{{.Image}}', container])).trim();
  const version = /^redis_version:(8\.0\.\d+)\r?$/m.exec(await query(['INFO', 'server']))?.[1];
  if (!/^sha256:[a-f\d]{64}$/.test(image) || !version)
    throw new Error('Could not verify the project Redis database.');
  async function isolate(data, examine) {
    if (
      !Buffer.isBuffer(data) ||
      data.length < 9 ||
      !data.subarray(0, rdb.length).equals(rdb) ||
      !/^\d{4}$/.test(data.toString('ascii', 5, 9))
    ) {
      throw new Error('The Redis RDB archive is invalid.');
    }
    return isolatedRedis(cli, image, data, signal, examine);
  }
  return {
    engine: 'redis',
    name: record.name,
    version,
    identity,
    canRestore: await redisRestoreAllowed(cli, container),
    compareInventory,
    check: data =>
      isolate(data, async check => {
        const inventory = await collectKeys(check);
        await collectKeys(check, true);
        return inventory;
      }),
    async inventory() {
      await verify();
      return collectKeys(query);
    },
    async export() {
      await verify();
      await verifyDataScope(query);
      await collectKeys(query);
      try {
        if ((await query(['SAVE'], { timeout: 60000 })) !== 'OK') throw new Error('Snapshot failed.');
        return {
          data: await cli(['exec', container, 'cat', '/data/dump.rdb'], {
            binaryLimit: backupLimit,
            timeout: 60000
          })
        };
      } catch (error) {
        if (error.name === 'AbortError' || error.code === 'OUTPUT_LIMIT') throw error;
        throw new Error(
          'Could not save the Redis snapshot. Check for an active snapshot or insufficient disk space and retry.'
        );
      }
    },
    async restore(data, verifyShared) {
      // The RDB decoder only runs in the disposable instance. Transfer selected key records to the verified target.
      const payload = await isolate(data, check => collectKeys(check, true));
      await verifyShared();
      await verify();
      if (!(await redisRestoreAllowed(cli, container))) throw new Error(empty);
      if (!payload.length) return;
      throwIfCancelled(signal);
      beginWrite();
      try {
        if ((await query(['-x', 'EVAL', install, '0'], { input: payload, timeout: 60000 })) !== 'OK')
          throw new Error('Restore failed.');
        if ((await query(['SAVE'], { timeout: 60000 })) !== 'OK') throw new Error('Snapshot failed.');
      } catch {
        throw new Error('Redis could not finish or persist the restore. Inspect the target before retrying.');
      }
    }
  };
}
