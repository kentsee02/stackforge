const slug = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const location = /^aws-[a-z\d-]+$/;
const host = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.turso\.io$/;

class TursoPreflightError extends Error {}

function settings(env) {
  const { STACKFORGE_TEST_TURSO_ORG: organization, STACKFORGE_TEST_TURSO_GROUP: group, STACKFORGE_TEST_TURSO_DATABASE: database,
    STACKFORGE_TEST_TURSO_REGION: region, STACKFORGE_TEST_TURSO_TOKEN: token } = env;
  if (![organization, group, database].every(value => slug.test(value ?? '')) || !location.test(region ?? '') || !token) {
    throw new TursoPreflightError('Supply the designated Turso organization, group, database, AWS location and Platform API token.');
  }
  return { organization, group, database, region, token };
}

async function readResource(config, collection, name) {
  const url = `https://api.turso.tech/v1/organizations/${config.organization}/${collection}/${name}`;
  const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + config.token, Accept: 'application/json' } });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new TursoPreflightError(`Turso ${collection} lookup returned HTTP ${response.status}.`);
  }
  return response.json();
}

try {
  const config = settings(process.env);
  const [{ group }, { database }] = await Promise.all([
    readResource(config, 'groups', config.group), readResource(config, 'databases', config.database)
  ]);
  if (group?.name !== config.group || !uuid.test(group.uuid ?? '') || !group.locations?.includes(config.region)) {
    throw new TursoPreflightError('The selected Turso group or AWS location could not be verified.');
  }
  if (database?.Name !== config.database || database.group !== config.group || !uuid.test(database.DbId ?? '') ||
      !host.test(database.Hostname ?? '') || !database.regions?.includes(config.region)) {
    throw new TursoPreflightError('The selected Turso database identity, group, host or location could not be verified.');
  }
  console.log(`Verified ${config.organization}/${config.group}/${config.database} in ${config.region} through read-only Turso Platform API requests.`);
} catch (error) {
  console.error(error instanceof TursoPreflightError ? error.message : 'Unable to verify the Turso test database with the Platform API.');
  process.exitCode = 1;
}
