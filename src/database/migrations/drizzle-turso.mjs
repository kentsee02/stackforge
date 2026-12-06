import { createHmac, randomBytes } from 'node:crypto';
import { resolveStartup } from '../../workspace/service-directories.mjs';
import { drizzleHistoryEntries, matchDrizzleHistory } from './drizzle-history.mjs';

const signingKey = randomBytes(32);
const hostedPreview = 'The Turso connection or migration history could not be verified.';
const stale = 'The hosted migration check changed. Review the connection again.';
const hostPattern =
  /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.aws-[a-z]{2}(?:-[a-z\d]{1,14}){1,3}-\d{1,2})?\.turso\.io$/;
const tokenPattern = /^[A-Za-z\d_-]+\.[A-Za-z\d_-]+\.[A-Za-z\d_-]+$/;

export const isTursoDatabaseHostname = value => typeof value === 'string' && hostPattern.test(value.toLowerCase());

function endpointFor(config) {
  const url = URL.parse(config.value ?? '');
  if (
    !url ||
    !['libsql:', 'https:'].includes(url.protocol) ||
    !isTursoDatabaseHostname(url.hostname) ||
    (url.port && url.port !== '443') ||
    url.hash ||
    url.search ||
    url.username ||
    url.password ||
    !['', '/'].includes(url.pathname) ||
    typeof config.token !== 'string' ||
    !config.tokenVariable ||
    config.tokenVariable === config.variable ||
    config.token.length > 8192 ||
    !tokenPattern.test(config.token)
  )
    return;
  const host = url.hostname.toLowerCase();
  return { host, port: 443, name: host.split('.')[0] };
}

async function readBody(response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    if (bytes > 256 * 1024) throw new Error(hostedPreview);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function query(host, token, sql, { send, signal }) {
  const control = AbortSignal.timeout(12000);
  const response = await send('https://' + host + '/v2/pipeline', {
    method: 'POST',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, control]) : control,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests: [{ type: 'execute', stmt: { sql, want_rows: true } }, { type: 'close' }] })
  });
  if (!response.ok) {
    await response.body?.cancel();
    const status = [401, 403].includes(response.status)
      ? 'hosted-authentication'
      : response.status === 404
        ? 'hosted-target-missing'
        : 'hosted-unreachable';
    throw Object.assign(new Error(hostedPreview), { status });
  }
  const { results } = await readBody(response);
  const result = results?.[0];
  if (
    results?.length !== 2 ||
    result.type !== 'ok' ||
    result.response?.type !== 'execute' ||
    results[1]?.type !== 'ok' ||
    results[1].response?.type !== 'close' ||
    !Array.isArray(result.response.result?.rows)
  )
    throw new Error(hostedPreview);
  return result.response.result.rows.map(row =>
    row.map(cell => {
      if (
        (cell.type === 'integer' && /^-?\d{1,20}$/.test(cell.value)) ||
        (cell.type === 'text' && typeof cell.value === 'string')
      )
        return cell.value;
      if (cell.type === 'null') return null;
      throw new Error(hostedPreview);
    })
  );
}

async function history(host, config, named, options) {
  const table = config.historyTable;
  if (/^sqlite_/i.test(table)) return { conflict: true };
  const inspect = sql => query(host, config.token, sql, options);
  const header = await inspect(`SELECT
    (SELECT type || ':' || upper(substr(ltrim(sql),1,20)) FROM sqlite_schema WHERE name='${table}'),
    EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger','index') AND substr(lower(name),1,7)<>'sqlite_' AND tbl_name<>'${table}');`);
  if (header.length !== 1 || header[0].length !== 2 || !['0', '1'].includes(header[0][1]))
    throw new Error(hostedPreview);
  const [[relation, populated]] = header;
  if (relation === null) return { rows: [], conflict: populated === '1' };
  if (!relation.startsWith('table:CREATE TABLE ')) return { conflict: true };
  const columns = await inspect(
    `SELECT name FROM pragma_table_xinfo('${table}', 'main') WHERE hidden=0 ORDER BY name;`
  );
  const layout = columns.flat().join(',');
  if (named && layout === 'created_at,hash,id') return { upgrade: true };
  if (layout !== (named ? 'applied_at,created_at,hash,id,name' : 'created_at,hash,id')) return { conflict: true };
  const rows = await inspect(`SELECT CAST(created_at AS TEXT), hash${named ? ', name' : ''} FROM main."${table}"
    ORDER BY ${named ? 'id' : 'created_at'} LIMIT 201;`);
  return { rows, conflict: !rows.length && populated === '1' };
}

export async function previewTursoDrizzle({
  project,
  identity,
  requirement,
  config,
  migration,
  checkPlan,
  respond,
  signal,
  send = fetch
}) {
  if (config.environmentConflict) return respond('environment-conflict', { sources: config.environmentSources });
  const endpoint = endpointFor(config);
  if (!endpoint) return respond(checkPlan ? 'hosted-configuration-needed' : 'hosted-preview');
  const fields = { target: endpoint, tokenVariable: config.tokenVariable };
  const expires =
    checkPlan === undefined
      ? String(Date.now() + 300000)
      : typeof checkPlan === 'string' && /^(\d{13})\.[a-f\d]{64}$/.exec(checkPlan)?.[1];
  const key =
    expires +
    '.' +
    createHmac('sha256', signingKey)
      .update(
        JSON.stringify([
          expires,
          project.id,
          identity,
          requirement.id,
          endpoint,
          config.tokenVariable,
          config.token,
          config.historyTable,
          migration.format,
          migration.files.map(({ tag, when, hash }) => [tag, when, hash])
        ])
      )
      .digest('hex');
  if (checkPlan === undefined) return respond('hosted-review', { ...fields, historyPlan: key });
  if (!expires || Number(expires) <= Date.now() || checkPlan !== key) throw new Error(stale);
  await resolveStartup(project, [], identity);
  const { files, format } = migration;
  const named = format === 'v1';
  let state;
  try {
    state = await history(endpoint.host, config, named, { send, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    return respond(error.status ?? 'hosted-unreachable', { ...fields, historyPlan: key });
  }
  if (state.upgrade) return respond('history-upgrade-required', fields);
  const applied = !state.conflict && matchDrizzleHistory(files, state.rows, named);
  if (!applied) return respond('history-conflict', fields);
  return respond(applied.size === files.length ? 'current' : 'pending', {
    ...fields,
    historyPlan: key,
    migrations: drizzleHistoryEntries(files, applied, requirement)
  });
}
