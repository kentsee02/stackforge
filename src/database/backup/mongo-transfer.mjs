import { randomBytes } from 'node:crypto';
import { throwIfCancelled } from '../../platform/process.mjs';
import {
  mongoDevelopment,
  mongoMarker,
  mongoName,
  mongoPassword,
  mongoRoot
} from '../docker/mongo-development.mjs';
import { backupLimit } from './docker-transfer.mjs';
import { mongoBackupSignature } from './payload.mjs';

const label = 'io.stackforge.mongodb-restore-check';
const invalid = 'The MongoDB archive or its collection manifest is invalid.';
const unsupported = 'MongoDB backup supports up to 64 standard collections and 256 MiB of documents.';
const empty = 'MongoDB restore requires a verified empty project database.';
const collectionName = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$/;
const validCollection = value =>
  typeof value === 'string' &&
  collectionName.test(value) &&
  !value.startsWith('system.') &&
  !value.startsWith('_stackforge_');
const maxCollections = 64;
const maxDocumentBytes = 256 * 1024 * 1024;
const containerId = /^[a-f\d]{64}$/;

function decode(data) {
  const start = mongoBackupSignature.length;
  if (!Buffer.isBuffer(data) || !data.subarray(0, start).equals(mongoBackupSignature)) throw new Error(invalid);
  const end = data.indexOf(10, start);
  if (end < start || end - start > 8192) throw new Error(invalid);
  let manifest;
  try {
    manifest = JSON.parse(data.toString('utf8', start, end));
  } catch {
    throw new Error(invalid);
  }
  const { source, names } = manifest ?? {};
  const archive = data.subarray(end + 1);
  if (
    !mongoName(source) ||
    !Array.isArray(names) ||
    names.length > maxCollections ||
    new Set(names).size !== names.length ||
    !names.every(validCollection) ||
    (names.length ? archive[0] !== 31 || archive[1] !== 139 : archive.length !== 0)
  )
    throw new Error(invalid);
  return { source, names, archive };
}

async function tool(cli, container, program, args, options) {
  // No host credential files or passwords in command lines. Docker exec runs a bounded tool invocation.
  const script = `umask 077; cfg=$(mktemp); trap 'rm -f -- "$cfg"' EXIT;
    printf 'password: "%s"\n' "$MONGO_INITDB_ROOT_PASSWORD" > "$cfg";
    timeout 115s "$@" "--config=$cfg"`;
  return cli(
    [
      'exec',
      container,
      'sh',
      '-ec',
      script,
      'stackforge',
      program,
      '--host=127.0.0.1',
      '--port=27017',
      '--username=' + mongoRoot,
      '--authenticationDatabase=admin',
      ...args
    ],
    { timeout: 120000, ...options }
  );
}

async function inventory(query) {
  let rows;
  try {
    const output = await query(
      `
      const entries = database.getCollectionInfos().filter(entry => entry.name !== ${JSON.stringify(mongoMarker)});
      if (entries.length > ${maxCollections} || database.stats().dataSize > ${maxDocumentBytes}) throw new Error('Database too large');
      const items = entries.map(({name, type, options}) => {
        if (type !== 'collection' || options.capped || options.encryptedFields || options.clusteredIndex) throw new Error('Unsupported collection');
        const collection = database.getCollection(name);
        const indexes = collection.getIndexes().sort((left, right) => left.name.localeCompare(right.name));
        return { name, details: EJSON.stringify({ options, indexes, count: collection.countDocuments({}) }) };
      });
      print(JSON.stringify(items));`,
      { timeout: 45000, stdoutLimit: 512 * 1024 }
    );
    rows = JSON.parse(output);
    if (
      !Array.isArray(rows) ||
      !rows.every(item => validCollection(item.name) && typeof item.details === 'string')
    )
      throw new Error(unsupported);
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error(unsupported);
  }
  return {
    names: rows.map(item => item.name).sort(),
    count: rows.length,
    objects: rows.map(({ name, details }) => JSON.stringify([name, details]))
  };
}

export async function mongoRestoreAllowed(cli, container, record) {
  const { query } = mongoDevelopment(cli, container, record);
  return (
    (await query(
      `print(database.getCollectionInfos().every(entry => entry.name === ${JSON.stringify(mongoMarker)}));`
    )) === 'true'
  );
}

async function importArchive(cli, container, data, target, toName = name => name) {
  const { source, names, archive } = data;
  if (!names.length) return;
  const mapping = names.flatMap(name => [
    '--nsInclude=' + source + '.' + name,
    '--nsFrom=' + source + '.' + name,
    '--nsTo=' + target + '.' + toName(name)
  ]);
  const path = '/tmp/stackforge-' + randomBytes(16).toString('hex') + '.archive.gz';
  try {
    await cli(['exec', '-i', container, 'sh', '-ec', 'umask 077; set -C; cat > "$1"', 'stackforge', path], {
      input: archive,
      timeout: 60000
    });
    await tool(
      cli,
      container,
      'mongorestore',
      [
        '--archive=' + path,
        '--gzip',
        '--stopOnError',
        '--maintainInsertionOrder',
        '--numParallelCollections=1',
        ...mapping
      ],
      {}
    );
  } finally {
    await cli(['exec', container, 'rm', '-f', '--', path], { signal: null, timeout: 10000 }).catch(() => {});
  }
}

async function isolatedRestore(cli, image, data, signal) {
  const nonce = randomBytes(16).toString('hex');
  const name = 'stackforge-mongo-restore-' + nonce;
  const database = 'stackforge_check';
  try {
    const container = (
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
          '2g',
          '--pids-limit',
          '256',
          '--tmpfs',
          '/data/db:rw,size=768m,mode=1777',
          '--tmpfs',
          '/data/configdb:rw,size=16m,mode=1777',
          '--env',
          'MONGO_INITDB_ROOT_USERNAME=' + mongoRoot,
          '--env',
          'MONGO_INITDB_ROOT_PASSWORD',
          '--env',
          mongoPassword,
          image,
          '--wiredTigerCacheSizeGB',
          '0.25',
          '--setParameter',
          'indexBuildMinAvailableDiskSpaceMB=64'
        ],
        {
          timeout: 30000,
          extraEnv: {
            MONGO_INITDB_ROOT_PASSWORD: randomBytes(24).toString('hex'),
            [mongoPassword]: randomBytes(24).toString('hex')
          }
        }
      )
    ).trim();
    if (!containerId.test(container)) throw new Error(invalid);
    const { query, initialize } = mongoDevelopment(cli, container, { name: database, key: nonce });
    await initialize(signal);
    await importArchive(cli, container, data, database);
    const result = await inventory(query);
    if (JSON.stringify(result.names) !== JSON.stringify([...data.names].sort())) throw new Error(invalid);
    return result;
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('The MongoDB backup could not be restored and verified in isolation.');
  } finally {
    try {
      const [container, marker] = (
        await cli(['container', 'inspect', '--format', '{{.Id}} {{index .Config.Labels "' + label + '"}}', name], {
          signal: null,
          timeout: 10000
        })
      )
        .trim()
        .split(' ');
      if (containerId.test(container) && marker === nonce)
        await cli(['container', 'rm', '-fv', container], { signal: null, timeout: 30000 });
    } catch {
      /* Cleanup is allowed only for the matching disposable container. */
    }
  }
}

export async function mongoArchiveTarget({ cli, record, verify, identity, beginWrite, signal }) {
  const { container } = await verify();
  const { query } = mongoDevelopment(cli, container, record);
  const image = (await cli(['container', 'inspect', '--format', '{{.Image}}', container])).trim();
  const version = await query('print(database.version());');
  if (!/^sha256:[a-f\d]{64}$/.test(image) || !/^8\.0\.\d+$/.test(version))
    throw new Error('Could not verify the project MongoDB database.');
  return {
    engine: 'mongodb',
    name: record.name,
    version,
    identity,
    canRestore: await mongoRestoreAllowed(cli, container, record),
    check: data => isolatedRestore(cli, image, decode(data), signal),
    async inventory() {
      await verify();
      return inventory(query);
    },
    async export() {
      await verify();
      const { names } = await inventory(query);
      const header = Buffer.concat([
        mongoBackupSignature,
        Buffer.from(JSON.stringify({ source: record.name, names }) + '\n')
      ]);
      try {
        const archive = names.length
          ? await tool(
              cli,
              container,
              'mongodump',
              ['--archive', '--gzip', '--db=' + record.name, '--excludeCollection=' + mongoMarker],
              { binaryLimit: backupLimit - header.length }
            )
          : Buffer.alloc(0);
        return { data: Buffer.concat([header, archive]) };
      } catch (error) {
        if (error.name === 'AbortError' || error.code === 'OUTPUT_LIMIT') throw error;
        throw new Error(
          'Could not create the MongoDB backup. Check the project database and available disk space.'
        );
      }
    },
    async restore(raw) {
      const data = decode(raw);
      await verify();
      if (!(await mongoRestoreAllowed(cli, container, record))) throw new Error(empty);
      if (!data.names.length) return;
      throwIfCancelled(signal);
      beginWrite();
      const prefix = '_stackforge_restore_' + randomBytes(12).toString('hex') + '_';
      const staged = new Map(data.names.map((name, index) => [name, prefix + index]));
      try {
        await importArchive(cli, container, data, record.name, name => staged.get(name));
        await verify();
        await query(`
          if (identity() !== ${JSON.stringify(record.mongoDatabase)}) throw new Error('Target changed');
          const moves = ${JSON.stringify([...staged])};
          const names = database.getCollectionNames().filter(name => name !== ${JSON.stringify(mongoMarker)});
          if (names.length !== moves.length || moves.some(([, scratch]) => !names.includes(scratch))) throw new Error('Target is occupied');
          for (const [name, scratch] of moves) {
            const prefix = database.getName() + '.';
            const result = admin.runCommand({ renameCollection: prefix + scratch, to: prefix + name, dropTarget: false });
            if (!result.ok) throw new Error('Target is occupied');
          }
        `);
      } catch {
        throw new Error(
          'MongoDB restore did not finish. Inspect the target before retrying with an empty project database.'
        );
      }
    }
  };
}
