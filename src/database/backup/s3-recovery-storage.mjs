import { createHash, createHmac, randomUUID } from 'node:crypto';
import { request } from 'node:https';
import { isIP } from 'node:net';

const invalid = 'Configure an HTTPS S3 endpoint, dedicated bucket, and private recovery prefix.';
const unavailable =
  'Could not access the recovery object store. Check its certificate, credentials, and permissions.';
const changed = 'The recovery object version changed in the object store.';
const versioning = 'Enable bucket versioning on the dedicated SQL Server recovery bucket.';
const privateBucket = 'Could not verify that the recovery bucket has private access.';
const digest = value => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest();
const encode = value =>
  encodeURIComponent(value).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
const empty = Buffer.alloc(0);

function privatePolicy({ code, data }) {
  const text = data.toString();
  if (code === 404) return /<Code>NoSuchBucketPolicy<\/Code>/.test(text);
  if (code !== 200) return false;
  let policy;
  try {
    policy = JSON.parse(text);
  } catch {
    return false;
  }
  const rules = Array.isArray(policy?.Statement) ? policy.Statement : [policy?.Statement];
  return rules.every(rule => {
    if (rule?.Effect === 'Deny') return true;
    if (rule?.Effect !== 'Allow' || !rule.Principal || rule.NotPrincipal) return false;
    const principals =
      typeof rule.Principal === 'string' ? [rule.Principal] : Object.values(rule.Principal).flat();
    return (
      principals.length > 0 &&
      principals.every(value => typeof value === 'string' && value.length > 0 && !/[?*]/.test(value))
    );
  });
}

export function s3RecoveryProfile({ endpoint, bucket, prefix, region = 'us-east-1' }) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error(invalid);
  }
  if (
    url.protocol !== 'https:' ||
    url.pathname !== '/' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    isIP(url.hostname) ||
    !/^[a-z\d](?:[a-z\d.-]*[a-z\d])?\.[a-z\d]+$/i.test(url.hostname) ||
    !/^[a-z\d][a-z\d-]{1,61}[a-z\d]$/.test(bucket ?? '') ||
    !/^[a-z\d][a-z\d_-]{0,47}(?:\/[a-z\d][a-z\d_-]{0,47}){0,2}$/i.test(prefix ?? '') ||
    !/^[a-z\d-]{1,32}$/.test(region ?? '')
  )
    throw new Error(invalid);
  return { endpoint: url.origin, bucket, prefix, region };
}

export function s3RecoveryCredentials(accessKey, secretKey) {
  if (
    !/^[a-zA-Z0-9_-]{3,128}$/.test(accessKey ?? '') ||
    typeof secretKey !== 'string' ||
    !/^[\x21-\x7e]{8,256}$/.test(secretKey)
  )
    throw new Error('Enter valid credentials for the private object store.');
  return { accessKey, secretKey };
}

/** @param {ReturnType<typeof s3RecoveryProfile>} profile @param {ReturnType<typeof s3RecoveryCredentials>} credentials @param {{ signal?: AbortSignal, ca?: Buffer }} [options] */
export function s3RecoveryStorage(profile, credentials, { signal, ca } = {}) {
  const endpoint = new URL(profile.endpoint);
  const { bucket, prefix, region } = profile;
  const { accessKey, secretKey } = credentials;
  const bucketPath = '/' + bucket;
  function invoke(
    method,
    path,
    { body = empty, query = '', headers: supplied = {}, limit = 8192, operationSignal = signal } = {}
  ) {
    const date = new Date()
      .toISOString()
      .replace(/[:-]/g, '')
      .replace(/\.\d{3}Z$/, 'Z');
    const day = date.slice(0, 8);
    const scope = `${day}/${region}/s3/aws4_request`;
    const hash = digest(body);
    const headers = { ...supplied, host: endpoint.host, 'x-amz-content-sha256': hash, 'x-amz-date': date };
    const names = Object.keys(headers).sort();
    const signed = names.join(';');
    const canonical = [
      method,
      path,
      query,
      names.map(name => `${name}:${headers[name]}`).join('\n') + '\n',
      signed,
      hash
    ].join('\n');
    const key = hmac(hmac(hmac(hmac('AWS4' + secretKey, day), region), 's3'), 'aws4_request');
    const signature = hmac(key, ['AWS4-HMAC-SHA256', date, scope, digest(canonical)].join('\n')).toString('hex');
    const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
    return new Promise((resolve, reject) => {
      const req = request(
        endpoint,
        {
          method,
          path: path + (query ? '?' + query : ''),
          ca,
          signal: operationSignal,
          headers: { ...headers, authorization, ...(method === 'PUT' && { 'content-length': body.length }) }
        },
        async res => {
          try {
            const chunks = [];
            let bytes = 0;
            for await (const chunk of res) {
              bytes += chunk.length;
              if (bytes > limit) throw new Error('The remote backup exceeds the 64 MiB limit.');
              chunks.push(chunk);
            }
            resolve({ code: res.statusCode, headers: res.headers, data: Buffer.concat(chunks, bytes) });
          } catch (error) {
            res.destroy();
            reject(error);
          }
        }
      );
      const timeout = setTimeout(() => req.destroy(new Error(unavailable)), 120000);
      req.once('close', () => clearTimeout(timeout));
      req.once('error', error => reject(error.name === 'AbortError' ? error : new Error(unavailable)));
      req.end(body);
    });
  }

  return {
    async verify() {
      const [result, policy, acl] = await Promise.all(
        ['versioning', 'policy', 'acl'].map(query => invoke('GET', bucketPath, { query: query + '=' }))
      );
      if (result.code !== 200) throw new Error(unavailable);
      if (!/<Status>Enabled<\/Status>/.test(result.data.toString())) throw new Error(versioning);
      const access = acl.data.toString();
      if (
        !privatePolicy(policy) ||
        acl.code !== 200 ||
        !/<AccessControlList[\s>]/.test(access) ||
        /<URI(?:\s[^>]*)?>/.test(access)
      )
        throw new Error(privateBucket);
    },
    file(action) {
      const path = `${bucketPath}/${prefix}/${action}/${randomUUID()}.bak`;
      let recorded;
      const revision = result => {
        const tag = result.headers.etag;
        const version = result.headers['x-amz-version-id'];
        if (
          !/^"[\da-f-]{16,128}"$/i.test(tag ?? '') ||
          typeof version !== 'string' ||
          version === 'null' ||
          !/^[\x21-\x7e]{1,1024}$/.test(version)
        )
          throw new Error(versioning);
        return { tag, version };
      };
      const versionQuery = () => 'versionId=' + encode(recorded.version);
      const sameRevision = actual => actual.tag === recorded.tag && actual.version === recorded.version;
      return {
        url: 's3://' + endpoint.host + path,
        async upload(data) {
          const result = await invoke('PUT', path, { body: data, headers: { 'if-none-match': '*' } });
          if (result.code !== 200) throw new Error(unavailable);
          recorded = revision(result);
        },
        async read(limit) {
          const head = await invoke('HEAD', path);
          if (head.code !== 200) throw new Error(unavailable);
          const now = revision(head);
          if (!recorded) recorded = now;
          if (!sameRevision(now)) throw new Error(changed);
          const bytes = Number(head.headers['content-length']);
          if (!Number.isInteger(bytes) || bytes < 1 || bytes > limit)
            throw new Error('The remote backup exceeds the 64 MiB limit.');
          const result = await invoke('GET', path, {
            query: versionQuery(),
            headers: { 'if-match': recorded.tag },
            limit
          });
          if (result.code !== 200 || !sameRevision(revision(result)) || bytes !== result.data.length)
            throw new Error(changed);
          return result.data;
        },
        async remove() {
          if (recorded) {
            const result = await invoke('DELETE', path, { query: versionQuery(), operationSignal: null });
            if (result.code === 403)
              throw new Error('The object store denied deletion of the recorded recovery object version.');
            if (result.code !== 204)
              throw new Error(
                'Could not remove the temporary recovery object version. Check the storage permissions and lifecycle policy.'
              );
          }
        }
      };
    }
  };
}
