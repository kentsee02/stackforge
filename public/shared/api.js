// @ts-check

/** @type {string | undefined} */
let token;
/** @type {Promise<string> | undefined} */
let tokenRequest;

/** @param {Response} response @param {string} [fallback] */
async function responseError(response, fallback) {
  const data = await response.json().catch(() => ({}));
  return Object.assign(
    new Error(data?.error || fallback || 'StackForge could not complete this request. Try again.'),
    {
      status: response.status,
      code: typeof data?.code === 'string' ? data.code : undefined,
      params: data?.params && typeof data.params === 'object' ? data.params : undefined,
      diagnostic: data?.diagnostic,
      data
    }
  );
}

/** @param {unknown} error */
export function errorMessage(error) {
  if (error && typeof error === 'object') {
    const item = /** @type {{ code?: unknown, params?: unknown, message?: unknown }} */ (error);
    const fallback = typeof item.message === 'string' ? item.message : '';
    if (typeof item.code === 'string') {
      const params =
        item.params && typeof item.params === 'object' && !Array.isArray(item.params)
          ? /** @type {Record<string, string | number>} */ (item.params)
          : undefined;
      return { code: item.code, params, fallback };
    }
    return fallback;
  }
  return typeof error === 'string' ? error : '';
}

/** @param {string} path @param {{ signal?: AbortSignal, timeout?: number | null, fallback?: string }} [options] */
export async function request(path, { signal, timeout = 5000, fallback } = {}) {
  const response = await fetch(path, { signal: signal ?? deadline(timeout) });
  if (!response.ok) throw await responseError(response, fallback);
  const data = await response.json();
  if (path === '/api/state' && typeof data.token === 'string') token = data.token;
  return data;
}

/** @param {number | null} timeout */
function deadline(timeout) {
  return timeout === null ? undefined : AbortSignal.timeout(timeout);
}

async function writeToken() {
  if (token) return token;
  tokenRequest ??= request('/api/state')
    .then(() => {
      if (!token) throw new Error('StackForge could not complete this request. Try again.');
      return token;
    })
    .finally(() => {
      tokenRequest = undefined;
    });
  return tokenRequest;
}

/**
 * @param {string} path
 * @param {{ body?: string | Blob, headers?: Record<string, string>, timeout?: number | null, signal?: AbortSignal }} [options]
 */
export async function writeResponse(path, { body, headers = {}, timeout = 5000, signal } = {}) {
  // A write token is sent only to same-origin API endpoints.
  const url = new URL(path, location.origin);
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/'))
    throw new TypeError('Invalid local API path.');
  async function send() {
    signal?.throwIfAborted();
    const usedToken = await writeToken();
    signal?.throwIfAborted();
    const limit = deadline(timeout);
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { ...headers, 'X-StackForge-Token': usedToken },
      body,
      signal: signal && limit ? AbortSignal.any([signal, limit]) : (signal ?? limit)
    });
    if (response.status === 403 && token === usedToken) token = undefined;
    return response;
  }

  let response = await send();
  if (response.status === 403 && response.headers.get('X-StackForge-Write-Token') === 'refresh') {
    await response.body?.cancel().catch(() => {});
    response = await send();
  }
  if (response.ok) return response;
  throw await responseError(response);
}

/** @param {string} path @param {object} [data] @param {number | null} [timeout] @param {AbortSignal} [signal] */
export async function post(path, data = {}, timeout = 5000, signal) {
  const response = await writeResponse(path, {
    body: JSON.stringify(data),
    headers: { 'Content-Type': 'application/json' },
    timeout,
    signal
  });
  return response.json();
}
