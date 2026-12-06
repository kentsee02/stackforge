import { setTimeout as delay } from 'node:timers/promises';

export const mongoMarker = '_stackforge_owner';
export const mongoRoot = 'stackforge_root';
export const mongoUser = 'stackforge';
export const mongoPassword = 'STACKFORGE_MONGO_PASSWORD';
export const mongoName = value =>
  typeof value === 'string' &&
  /^[a-z][a-z\d_]{0,62}$/.test(value) &&
  !['admin', 'config', 'local'].includes(value);
const changed = 'Could not verify the project MongoDB database.';
const uuid = /^[A-Za-z0-9+/]{22}==$/;

export function mongoDevelopment(cli, container, record) {
  async function query(script, options) {
    // Docker injects credentials into exec's environment. They never appear in the script or arguments.
    const program = `
      const connection = new Mongo('mongodb://127.0.0.1:27017/?directConnection=true&serverSelectionTimeoutMS=2000');
      const admin = connection.getDB('admin');
      admin.auth(process.env.MONGO_INITDB_ROOT_USERNAME, process.env.MONGO_INITDB_ROOT_PASSWORD);
      const database = connection.getDB(${JSON.stringify(record.name)});
      const owner = database.getCollection(${JSON.stringify(mongoMarker)});
      function identity() {
        const entry = database.getCollectionInfos({ name: ${JSON.stringify(mongoMarker)} })[0];
        if (entry && owner.findOne({ _id: 'stackforge', key: ${JSON.stringify(record.key)} })) {
          return EJSON.serialize(entry.info.uuid).$binary.base64;
        }
      }
      ${script}`;
    try {
      return (
        await cli(
          [
            'exec',
            container,
            'sh',
            '-ec',
            'test "$(cat /proc/1/comm)" = mongod; exec mongosh --quiet --nodb --norc --eval "$1"',
            'stackforge',
            program
          ],
          options
        )
      ).trim();
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      throw new Error(changed);
    }
  }

  async function identity() {
    const value = await query('print(identity() || "");');
    if (!uuid.test(value) || (record.mongoDatabase && record.mongoDatabase !== value)) throw new Error(changed);
    return value;
  }

  async function initialize(signal) {
    const deadline = Date.now() + 90000;
    for (;;) {
      try {
        await query('print(database.version());');
        break;
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        if (Date.now() >= deadline)
          throw new Error('MongoDB did not become ready. Check the Docker container and retry.');
      }
      await delay(600, undefined, { signal });
    }
    if (record.mongoDatabase) return identity();
    await query(`
      if (!identity()) {
        if (database.getCollectionInfos().length || database.runCommand({ usersInfo: 1 }).users.length) throw new Error('Target is occupied');
        owner.insertOne({ _id: 'stackforge', key: ${JSON.stringify(record.key)} });
      }
      const user = ${JSON.stringify(mongoUser)};
      const existing = database.getUser(user);
      if (!existing) database.createUser({ user, pwd: process.env.${mongoPassword}, roles: ['readWrite'] });
      const roles = database.getUser(user).roles;
      if (roles.length !== 1 || roles[0].role !== 'readWrite' || roles[0].db !== database.getName()) throw new Error('Unexpected account roles');
      const app = new Mongo('mongodb://127.0.0.1:27017/?directConnection=true&serverSelectionTimeoutMS=2000');
      const appDatabase = app.getDB(database.getName());
      appDatabase.auth(user, process.env.${mongoPassword});
      if (!appDatabase.getCollection(${JSON.stringify(mongoMarker)}).findOne({ _id: 'stackforge' })) throw new Error('Unexpected account credentials');
    `);
    return identity();
  }

  return { query, initialize, identity };
}
