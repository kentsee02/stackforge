import { createHmac, randomBytes } from 'node:crypto';
import { developmentConnections, developmentOptions } from '../development-setup.mjs';
import { databaseKey } from '../discovery.mjs';
import { saveDatabaseEnvironment } from '../environment.mjs';
import { resolveStartup } from '../../workspace/service-directories.mjs';
import { throwIfCancelled } from '../../platform/process.mjs';
import {
  checkedNeonCompute,
  checkedNeonProject,
  cloudPgVersion,
  neonApi,
  neonOrgId,
  neonProjectId,
  neonRegionId,
  neonTargetChanged
} from './neon.mjs';

const stale = 'The cloud database review changed. Preview the operation again.';
const wait = 'Neon is still preparing this database. Refresh its status before retrying.';
const credentialNeeded = 'Connect a Neon organization before continuing.';
const localIdentity = project => databaseKey(project.id, project.folderIdentity);
const catalog = /^[a-z][a-z\d_]{0,47}$/;
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const approvalShape = /^(\d{13})\.([a-f\d]{24})\.[a-f\d]{64}$/;
const profileView = record => ({ id: record.org, name: record.orgName, plan: record.orgPlan });
const definiteFailure = error => [400, 401, 403, 404, 412, 422, 429].includes(error.status);

export function cloudDatabaseLifecycle({ registry, vault, available, fetchImpl, verifyShared }) {
  const signingKey = randomBytes(32);
  const current = project => registry.value.cloud?.[project.id];
  const store = (project, record) => registry.saveCloud(project.id, record);
  const eligibleServices = async project =>
    (await developmentOptions(project, ['postgres'])).options.filter(
      item => item.engine === 'postgres' && item.canCreate
    );

  async function verifyProject(project) {
    if (
      !available ||
      !project.imported ||
      !project.unmanaged ||
      !uuid.test(project.id) ||
      !project.folderIdentity
    ) {
      throw new Error('Cloud databases require a verified imported or cloned project.');
    }
    const record = current(project);
    if (record && record.owner !== localIdentity(project)) throw new Error(neonTargetChanged);
    await resolveStartup(project, []);
  }

  async function apiFor(record, signal) {
    if (!record || !neonOrgId.test(record.org ?? '')) throw new Error(credentialNeeded);
    return neonApi(await vault.read(record.keyRef), { fetchImpl, signal });
  }

  async function verifyTarget(api, org, instance) {
    const details = await api.project(instance.id);
    checkedNeonProject(details, { ...instance, org });
    const compute = checkedNeonCompute(await api.topology(instance.id), instance);
    const databaseId = await api.database(instance.id, compute.branch, instance.database);
    if (instance.databaseId && databaseId !== instance.databaseId) throw new Error(neonTargetChanged);
    return { ...compute, databaseId };
  }

  const previewKey = (project, action, data, plan) => {
    const fields = typeof plan === 'string' && approvalShape.exec(plan);
    const expires = plan === undefined ? String(Date.now() + 300000) : fields?.[1];
    const nonce = plan === undefined ? randomBytes(12).toString('hex') : fields?.[2];
    const signature = createHmac('sha256', signingKey)
      .update(JSON.stringify([expires, nonce, localIdentity(project), action, data]))
      .digest('hex');
    const id = [expires, nonce, signature].join('.');
    if (plan !== undefined && (!fields || Number(expires) <= Date.now() || id !== plan)) throw new Error(stale);
    return { id, nonce };
  };

  async function inspect(project, signal) {
    await registry.ready;
    await verifyProject(project);
    const record = current(project);
    if (!record) return { status: (await eligibleServices(project)).length ? 'unconfigured' : 'no-service' };
    const organization = profileView(record);
    const instance = record.instance;
    if (!instance) {
      try {
        const api = await apiFor(record, signal);
        const [regions, options] = await Promise.all([api.regions(), eligibleServices(project)]);
        return { status: 'configured', organization, regions, options };
      } catch (error) {
        throwIfCancelled(signal);
        return { status: 'access-unverified', organization, problem: cloudAccessProblem(error) };
      }
    }
    const { id, name, region, database, directory } = instance;
    const target = { id, name, region, database, directory };
    if (!id) return { status: 'creation-unverified', organization, target };
    if (instance.deleting) return { status: 'deleting', organization, target };
    if (!instance.databaseId) return { status: 'provisioning', organization, target };
    let compute;
    try {
      compute = await verifyTarget(await apiFor(record, signal), record.org, instance);
    } catch (error) {
      throwIfCancelled(signal);
      return { status: 'access-unverified', organization, target, problem: cloudAccessProblem(error) };
    }
    const { host, state, single, pending } = compute;
    const connections =
      state === 'active' && !pending ? await developmentConnections(project, directory, 'postgres') : [];
    return {
      status: pending ? 'changing' : state,
      organization,
      target: { ...target, host },
      connections,
      canStart: state === 'idle' && !pending,
      canSuspend: state === 'active' && !pending,
      canDelete: state === 'idle' && !pending && single
    };
  }

  function cloudAccessProblem(error) {
    if (
      [401, 403, 404].includes(error.status) ||
      error.message === neonTargetChanged ||
      error.message === 'The operating system credential store is unavailable.'
    )
      return error.message;
    return 'Could not reach the Neon management API.';
  }

  async function authorize(project, payload, signal, record) {
    if (!record && !(await eligibleServices(project)).length)
      throw new Error('No eligible PostgreSQL service was detected for this project.');
    const org = typeof payload.organization === 'string' ? payload.organization.trim() : '';
    if (!neonOrgId.test(org) || (record?.instance && org !== record.org))
      throw new Error('Enter the organization ID of the registered Neon project.');
    const key = typeof payload.key === 'string' ? payload.key.trim() : '';
    const api = neonApi(key, { fetchImpl, signal });
    const organization = await api.organization(org);
    if (record?.instance?.id && !record.instance.deleting)
      checkedNeonProject(await api.project(record.instance.id), { ...record.instance, org });
    throwIfCancelled(signal);
    const keyRef = await vault.save(key);
    try {
      await store(project, {
        ...record,
        owner: localIdentity(project),
        org,
        orgName: organization.name,
        orgPlan: organization.plan,
        keyRef
      });
    } catch (error) {
      await vault.remove(keyRef);
      throw error;
    }
    if (record?.keyRef) await vault.remove(record.keyRef);
    return { changed: true };
  }

  async function settle(project, record, api) {
    let instance = record.instance;
    if (!instance) return { changed: false };
    if (!instance.id) {
      await api.organization(record.org);
      const item = await api.findCreated(record.org, instance);
      if (!item)
        throw new Error('Neon has not returned the original project. Check the console and refresh later.');
      instance = { ...instance, ...checkedNeonProject(item, { ...instance, org: record.org }) };
      record = { ...record, instance };
      await store(project, record);
    }
    if (instance.deleting) {
      await api.organization(record.org);
      const item = await api.project(instance.id, true);
      if (item) {
        checkedNeonProject(item, { ...instance, org: record.org });
        return { changed: false };
      }
      await store(project, { ...record, instance: undefined });
    } else {
      let target;
      try {
        target = await verifyTarget(api, record.org, instance);
      } catch (error) {
        if (error.status === 404) throw new Error(wait);
        throw error;
      }
      const { branch, endpoint, host, databaseId } = target;
      if (!instance.databaseId)
        await store(project, { ...record, instance: { ...instance, branch, endpoint, host, databaseId } });
    }
    return { changed: true };
  }

  async function reviewCreate(project, record, api, payload, signal) {
    if (record.instance) throw new Error(stale);
    const { database, region, targetId, mode } = payload;
    if (
      typeof database !== 'string' ||
      !catalog.test(database) ||
      ['postgres', 'template0', 'template1'].includes(database) ||
      typeof region !== 'string' ||
      !neonRegionId.test(region)
    )
      throw new Error('Choose a valid Neon region and database name.');
    const [org, regions, options] = await Promise.all([
      api.organization(record.org),
      api.regions(),
      eligibleServices(project)
    ]);
    const service = options.find(item => item.id === targetId);
    const location = regions.find(item => item.id === region);
    if (!service || !location) throw new Error(stale);
    const plan = previewKey(
      project,
      'create',
      [record.keyRef, org, location, service.id, database, cloudPgVersion],
      mode === 'create' ? (payload.plan ?? '') : undefined
    );
    const name =
      'stackforge-' +
      project.name
        .toLowerCase()
        .replace(/[^a-z\d]+/g, '-')
        .slice(0, 22)
        .replace(/-$/, '') +
      '-' +
      plan.nonce;
    const target = { name, region, database, directory: service.directory };
    if (mode === 'preview')
      return {
        plan: plan.id,
        organization: org,
        location: location.name,
        targetId,
        target,
        evidence: service.evidence,
        pgVersion: cloudPgVersion
      };
    if (payload.confirm !== database || payload.acceptUsage !== true) throw new Error(stale);
    await verifyProject(project);
    throwIfCancelled(signal);
    const pending = {
      ...record,
      orgName: org.name,
      orgPlan: org.plan,
      instance: { ...target, requestedAt: Date.now() }
    };
    await store(project, pending);
    let result;
    try {
      result = await api.create({ org: record.org, ...target });
    } catch (error) {
      if (definiteFailure(error)) await store(project, record);
      throw error;
    }
    const marked = {
      ...pending,
      instance: { ...target, ...checkedNeonProject(result, { org: record.org, ...target }) }
    };
    await store(project, marked);
    return { changed: true };
  }

  async function verifyUse(project, instance) {
    const [stem, ...domain] = instance.host.split('.');
    for (const host of [instance.host, [stem + '-pooler', ...domain].join('.')]) {
      await verifyShared(project, { engine: 'postgres', host, name: instance.database, port: 5432 });
    }
  }

  async function reviewDeletion(project, record, instance, target, api, payload, signal) {
    if (!target.single || target.state !== 'idle' || target.pending)
      throw new Error(
        'Suspend the Neon compute and verify that this project contains only the registered database.'
      );
    async function verifyCatalogs() {
      const databases = await api.catalogNames(instance.id, target.branch);
      if (databases.length !== 1 || databases[0] !== instance.database)
        throw new Error(
          'The Neon project contains additional databases. Review them in Neon before deleting the project.'
        );
    }
    await verifyCatalogs();
    await verifyUse(project, instance);
    const preview = payload.mode === 'delete-preview';
    const approval = previewKey(
      project,
      'delete',
      [record.keyRef, record.org, instance, target],
      preview ? undefined : (payload.plan ?? '')
    );
    if (preview)
      return {
        plan: approval.id,
        target: { id: instance.id, name: instance.name, database: instance.database, host: instance.host }
      };
    if (payload.confirm !== instance.name) throw new Error(stale);
    await verifyProject(project);
    const latest = await verifyTarget(api, record.org, instance);
    if (JSON.stringify(target) !== JSON.stringify(latest)) throw new Error(stale);
    await verifyCatalogs();
    throwIfCancelled(signal);
    const deleting = { ...record, instance: { ...instance, deleting: true } };
    await store(project, deleting);
    try {
      await api.remove(instance.id);
    } catch (error) {
      if (definiteFailure(error) && error.status !== 404) await store(project, record);
      throw error;
    }
    return { changed: true };
  }

  async function action(project, payload, signal) {
    await registry.ready;
    await verifyProject(project);
    const record = current(project);
    const { mode } = payload;
    if (mode === 'authorize') return authorize(project, payload, signal, record);
    if (mode === 'disconnect' && !record?.instance) {
      if (record?.keyRef) await vault.remove(record.keyRef);
      await store(project, undefined);
      return { changed: true };
    }
    const api = await apiFor(record, signal);
    if (['preview', 'create'].includes(mode)) return reviewCreate(project, record, api, payload, signal);
    if (mode === 'refresh') return settle(project, record, api);
    const instance = record.instance;
    if (!instance?.databaseId || instance.deleting || !neonProjectId.test(instance.id)) throw new Error(wait);
    const target = await verifyTarget(api, record.org, instance);
    if (['delete-preview', 'delete'].includes(mode))
      return reviewDeletion(project, record, instance, target, api, payload, signal);
    if (mode === 'start' || mode === 'suspend') {
      if (target.pending || target.state !== (mode === 'start' ? 'idle' : 'active')) throw new Error(wait);
      if (mode === 'suspend') await verifyUse(project, instance);
      await verifyProject(project);
      throwIfCancelled(signal);
      await api.compute(instance.id, instance.endpoint, mode);
      return { changed: true };
    }
    if (mode !== 'save' || target.state !== 'active' || target.pending) throw new Error(wait);
    const settings = await developmentConnections(project, instance.directory, 'postgres');
    const item = settings.find(item => item.id === payload.requirementId && item.revision === payload.revision);
    if (!item)
      throw new Error('Choose a detected connection variable and wait for the development database to be ready.');
    const value = await api.connection(instance);
    return saveDatabaseEnvironment(project, { requirementId: item.id, revision: item.revision, value }, signal);
  }

  return {
    inspect,
    action,
    async guardRemoval(project) {
      await registry.ready;
      if (current(project)?.instance)
        throw new Error('Delete the registered cloud database before removing this project.');
    },
    async removeProfile(project) {
      await registry.ready;
      const record = current(project);
      if (!record || record.instance) return;
      await vault.remove(record.keyRef);
      await store(project, undefined);
    }
  };
}
