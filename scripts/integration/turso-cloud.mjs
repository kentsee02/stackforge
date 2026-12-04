import { isTursoDatabaseHostname } from '../../src/database/migrations/drizzle-turso.mjs';

const slug = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const location = /^aws-[a-z\d-]+$/;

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
  const reportedRegions = [database?.primaryRegion, ...(Array.isArray(database?.regions) ? database.regions : [])]
    .filter(value => typeof value === 'string');
  const checks = {
    name: database?.Name === config.database,
    group: database?.group === config.group,
    id: uuid.test(database?.DbId ?? ''),
    hostname: isTursoDatabaseHostname(database?.Hostname),
    region: reportedRegions.length === 0 || reportedRegions.some(value => value === config.region || 'aws-' + value === config.region)
  };
  const mismatches = Object.keys(checks).filter(field => !checks[field]);
  if (!checks.hostname) {
    const labels = typeof database?.Hostname === 'string' ? database.Hostname.toLowerCase().split('.') : [];
    console.log(`Turso hostname has ${labels.length} labels, AWS region label ${labels[1]?.startsWith('aws-') === true}, Turso DNS suffix ${labels.slice(-2).join('.') === 'turso.io'}.`);
  }
  if (mismatches.length) throw new TursoPreflightError('Could not verify Turso database fields: ' + mismatches.join(', ') + '.');
  console.log(`Verified ${config.organization}/${config.group}/${config.database} in ${config.region} through read-only Turso Platform API requests.`);
} catch (error) {
  console.error(error instanceof TursoPreflightError ? error.message : 'Unable to verify the Turso test database with the Platform API.');
  process.exitCode = 1;
}
