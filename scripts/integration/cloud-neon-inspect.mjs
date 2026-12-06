import { neonApi, neonOrgId, neonProjectId, neonRegionId } from '../../src/database/cloud/neon.mjs';

const org = process.env.STACKFORGE_TEST_NEON_ORG;
const region = process.env.STACKFORGE_TEST_NEON_REGION;
const key = process.env.STACKFORGE_TEST_NEON_KEY;
const name = process.env.STACKFORGE_TEST_NEON_INSPECT;

async function inspect() {
  if (
    !neonOrgId.test(org ?? '') ||
    !neonRegionId.test(region ?? '') ||
    !/^stackforge-saas-starter-[a-f\d]{24}$/.test(name ?? '')
  ) {
    throw new Error('Supply the exact project name from a StackForge acceptance run.');
  }
  const api = neonApi(key);
  const { plan } = await api.organization(org);
  const tier = /^(free|launch|scale|business|enterprise)(?=$|[_-])/i.exec(plan)?.[1]?.toLowerCase();
  if (tier) console.log('Neon organization tier: ' + tier);
  const params = new URLSearchParams({ org_id: org, search: name, limit: '20' });
  const response = await fetch('https://console.neon.tech/api/v2/projects?' + params, {
    headers: { Authorization: 'Bearer ' + key },
    redirect: 'error',
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error('Could not list the reviewed Neon project. HTTP ' + response.status + '.');
  const data = await response.json();
  if (
    !Array.isArray(data.projects) ||
    data.unavailable_project_ids?.length ||
    data.pagination?.cursor ||
    data.pagination?.next
  ) {
    throw new Error('Neon did not return a complete project search result.');
  }
  const matches = data.projects.filter(item => item.name === name);
  console.log('Exact project matches: ' + matches.length);
  if (!matches.length) return;
  const [match] = matches;
  if (matches.length !== 1 || !neonProjectId.test(match.id ?? '') || match.org_id !== org) {
    throw new Error('Could not verify the exact project and organization.');
  }
  const item = await api.project(match.id);
  const { branches, endpoints, complete } = await api.topology(match.id);
  const branch = branches.find(entry => entry.default === true);
  console.log(
    JSON.stringify({
      id: match.id,
      organizationMatches: item?.org_id === org,
      nameMatches: item?.name === name,
      regionMatches: item?.region_id === region,
      pgVersionMatches: Number(item?.pg_version) === 17,
      createdAt: Number.isFinite(Date.parse(item?.created_at)) ? new Date(item.created_at).toISOString() : null,
      creationSource: ['api', 'console'].includes(match.creation_source) ? match.creation_source : 'unrecognized',
      completeTopology: complete,
      branches: branches.length,
      endpoints: endpoints.length,
      mainIsDefault: branch?.name === 'main',
      defaultHasProjectId: branch?.project_id === match.id,
      endpointHasRegion: endpoints[0]?.region_id === region,
      expectedCatalogOnly:
        branch && /^br-[a-z\d-]{3,57}$/.test(branch.id)
          ? JSON.stringify(await api.catalogNames(match.id, branch.id)) === '["stackforge_neon_ci"]'
          : false
    })
  );
}

try {
  await inspect();
} catch (error) {
  process.exitCode = 1;
  const message = error.message ?? '';
  console.error(
    /^(Supply the exact|Could not list the reviewed|Neon did not return|Could not verify the exact)/.test(message)
      ? message
      : 'Could not inspect the prior Neon acceptance project.'
  );
}
