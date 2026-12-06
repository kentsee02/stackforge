const apiRoot = 'https://console.neon.tech/api/v2';
const apiUnavailable = 'Could not reach the Neon management API.';
export const neonTargetChanged = 'Could not verify the registered Neon project and compute.';
export const neonOrgId = /^[a-z\d][a-z\d-]{2,59}$/;
export const neonProjectId = /^[a-z\d][a-z\d-]{2,59}$/;
export const neonRegionId = /^aws-[a-z\d-]{3,44}$/;
const keyPattern = /^[A-Za-z0-9_.-]{16,4096}$/;
const endpointId = /^ep-[a-z\d-]{3,57}$/;
const branchId = /^br-[a-z\d-]{3,57}$/;
export const cloudRole = 'stackforge_owner';
export const cloudBranch = 'main';
export const cloudPgVersion = 17;

const errors = {
  401: 'Neon rejected the management key.',
  403: 'The Neon management key lacks permission for this operation.',
  404: 'Neon could not find the requested resource.',
  409: 'Neon is already updating this resource. Refresh its status before retrying.',
  412: 'Neon rejected this operation under its current project or plan settings.',
  422: 'Neon rejected the requested settings. Review the organization and region.',
  423: 'Neon is already updating this resource. Refresh its status before retrying.',
  429: 'Neon is rate limiting requests. Refresh its status before retrying.'
};

function displayName(value, length) {
  return typeof value === 'string' && value.length > 0 && value.length <= length && !/[\x00-\x1f\x7f]/.test(value);
}

async function responseJson(response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    if (bytes > 512 * 1024) throw new Error(apiUnavailable);
    chunks.push(chunk);
  }
  return bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

/** @param {string} key @param {{ fetchImpl?: typeof fetch, signal?: AbortSignal }} [options] */
export function neonApi(key, { fetchImpl = fetch, signal } = {}) {
  if (typeof key !== 'string' || !keyPattern.test(key)) throw new Error('Enter a valid Neon management key.');
  /** @param {string} path @param {{ method?: string, body?: object, allowMissing?: boolean, operationSignal?: AbortSignal }} [options] */
  async function request(path, { method = 'GET', body, allowMissing = false, operationSignal = signal } = {}) {
    const timeout = AbortSignal.timeout(15000);
    let response;
    try {
      response = await fetchImpl(apiRoot + path, {
        method,
        redirect: 'error',
        signal: operationSignal ? AbortSignal.any([operationSignal, timeout]) : timeout,
        headers: {
          Authorization: 'Bearer ' + key,
          Accept: 'application/json',
          ...(body && { 'Content-Type': 'application/json' })
        },
        ...(body && { body: JSON.stringify(body) })
      });
      if (response.ok) return await responseJson(response);
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      if (operationSignal?.aborted) throw error;
      throw new Error(apiUnavailable);
    }
    if (allowMissing && response.status === 404) return null;
    throw Object.assign(
      new Error(
        errors[response.status] ??
          (response.status < 500 ? 'Neon could not perform this operation.' : apiUnavailable)
      ),
      { status: response.status }
    );
  }

  return {
    async organization(id) {
      if (!neonOrgId.test(id)) throw new Error('Enter the Neon organization ID.');
      const item = await request('/organizations/' + id);
      if (item.id !== id || !displayName(item.name, 128) || !displayName(item.plan, 64))
        throw new Error('Could not verify the Neon organization and billing plan.');
      return { id, name: item.name, plan: item.plan };
    },
    async regions() {
      const { regions } = await request('/regions');
      if (!Array.isArray(regions) || regions.length > 160) throw new Error(apiUnavailable);
      return regions
        .filter(item => neonRegionId.test(item.region_id ?? '') && displayName(item.name, 128))
        .map(item => ({ id: item.region_id, name: item.name, default: item.default === true }));
    },
    async create({ org, name, region, database }) {
      const response = await request('/projects', {
        method: 'POST',
        operationSignal: null,
        body: {
          project: {
            org_id: org,
            name,
            region_id: region,
            pg_version: cloudPgVersion,
            store_passwords: true,
            branch: { name: cloudBranch, database_name: database, role_name: cloudRole },
            default_endpoint_settings: { autoscaling_limit_min_cu: 0.25, autoscaling_limit_max_cu: 0.25 }
          }
        }
      });
      return response.project;
    },
    async project(id, allowMissing = false) {
      const result = await request('/projects/' + id, { allowMissing });
      return result === null ? null : result.project;
    },
    async findCreated(org, { name, requestedAt }) {
      const params = new URLSearchParams({ org_id: org, search: name, limit: '20' });
      const result = await request('/projects?' + params);
      if (
        !Array.isArray(result.projects) ||
        result.unavailable_project_ids?.length ||
        result.pagination?.cursor ||
        result.pagination?.next
      ) {
        throw new Error(neonTargetChanged);
      }
      const matches = result.projects.filter(item => item.name === name);
      if (!matches.length) return null;
      const [item] = matches;
      const time = Date.parse(item.created_at);
      // The random name belongs to one persisted creation request. Exclude older or independently recreated projects.
      if (
        matches.length !== 1 ||
        item.org_id !== org ||
        item.creation_source !== 'api' ||
        !neonProjectId.test(item.id) ||
        !Number.isFinite(time) ||
        time < requestedAt - 30000 ||
        time > requestedAt + 120000
      )
        throw new Error(neonTargetChanged);
      return this.project(item.id);
    },
    async topology(id) {
      const [branchPage, endpointPage] = await Promise.all([
        request('/projects/' + id + '/branches'),
        request('/projects/' + id + '/endpoints')
      ]);
      const { branches } = branchPage;
      const { endpoints } = endpointPage;
      if (!Array.isArray(branches) || !Array.isArray(endpoints)) throw new Error(neonTargetChanged);
      return {
        branches,
        endpoints,
        complete:
          !branchPage.pagination?.next && !endpointPage.pagination?.next && !endpointPage.pagination?.cursor
      };
    },
    async database(project, branch, name) {
      const { database } = await request('/projects/' + project + '/branches/' + branch + '/databases/' + name);
      const id = String(database?.id ?? '');
      if (
        !/^[a-z\d-]{1,72}$/.test(id) ||
        database?.branch_id !== branch ||
        database.name !== name ||
        database.owner_name !== cloudRole
      ) {
        throw new Error(neonTargetChanged);
      }
      return id;
    },
    async catalogNames(project, branch) {
      const { databases } = await request('/projects/' + project + '/branches/' + branch + '/databases');
      if (!Array.isArray(databases)) throw new Error(neonTargetChanged);
      return databases.map(item => item.name);
    },
    async compute(project, endpoint, action) {
      if (!['start', 'suspend'].includes(action)) throw new Error(neonTargetChanged);
      await request(`/projects/${project}/endpoints/${endpoint}/${action}`, {
        method: 'POST',
        operationSignal: null
      });
    },
    async remove(id) {
      await request('/projects/' + id, { method: 'DELETE', operationSignal: null });
    },
    async connection(record) {
      const args = new URLSearchParams({
        branch_id: record.branch,
        endpoint_id: record.endpoint,
        database_name: record.database,
        role_name: cloudRole,
        pooled: 'false'
      });
      const { uri } = await request(`/projects/${record.id}/connection_uri?` + args);
      const parsed = typeof uri === 'string' && uri.length <= 4096 && URL.parse(uri);
      if (
        !parsed ||
        parsed.protocol !== 'postgresql:' ||
        parsed.hostname !== record.host ||
        (parsed.port && parsed.port !== '5432') ||
        parsed.pathname !== '/' + record.database ||
        parsed.username !== cloudRole ||
        !parsed.password ||
        parsed.hash ||
        !['require', 'verify-ca', 'verify-full'].includes(parsed.searchParams.get('sslmode')) ||
        [...parsed.searchParams.keys()].some(key => !['sslmode', 'channel_binding'].includes(key))
      )
        throw new Error(neonTargetChanged);
      return uri;
    }
  };
}

export function checkedNeonProject(item, record) {
  if (
    !item ||
    !neonProjectId.test(item.id ?? '') ||
    (record.id && item.id !== record.id) ||
    item.org_id !== record.org ||
    item.name !== record.name ||
    item.region_id !== record.region ||
    Number(item.pg_version) !== cloudPgVersion ||
    !Date.parse(item.created_at) ||
    (record.createdAt && record.createdAt !== item.created_at)
  )
    throw new Error(neonTargetChanged);
  return { id: item.id, createdAt: item.created_at };
}

export function checkedNeonCompute(topology, record) {
  const branch = topology.branches.find(item => item.name === cloudBranch && item.default === true);
  const endpoint = topology.endpoints.find(item => item.type === 'read_write' && item.branch_id === branch?.id);
  if (
    !branchId.test(branch?.id ?? '') ||
    branch.project_id !== record.id ||
    (record.branch && branch.id !== record.branch) ||
    !endpointId.test(endpoint?.id ?? '') ||
    (record.endpoint && endpoint.id !== record.endpoint) ||
    endpoint.project_id !== record.id ||
    endpoint.region_id !== record.region ||
    typeof endpoint.host !== 'string' ||
    !endpoint.host.startsWith(endpoint.id + '.') ||
    !/^[a-z\d.-]+\.aws\.neon\.tech$/.test(endpoint.host) ||
    (record.host && record.host !== endpoint.host)
  )
    throw new Error(neonTargetChanged);
  const state = ['active', 'idle', 'init', 'disabled'].includes(endpoint.current_state)
    ? endpoint.current_state
    : 'unknown';
  const pending = typeof endpoint.pending_state === 'string' && endpoint.pending_state !== endpoint.current_state;
  return {
    branch: branch.id,
    endpoint: endpoint.id,
    host: endpoint.host,
    state,
    pending,
    single: topology.complete && topology.branches.length === 1 && topology.endpoints.length === 1
  };
}
