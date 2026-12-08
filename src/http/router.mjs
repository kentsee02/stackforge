// @ts-check
import { timingSafeEqual } from 'node:crypto';
import { apiError } from '../contracts/api-errors.mjs';
import { send } from './response.mjs';
import { limitRequestBody } from './request-deadline.mjs';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {import('../contracts/api-errors.mjs').ApiErrorPayload} ApiErrorPayload */
/** @typedef {'creation' | 'clone' | 'removals' | 'workspace'} RouteGuard */
/** @typedef {{ req: IncomingMessage, res: ServerResponse, url: URL, params: string[] }} RequestContext */
/** @typedef {RequestContext & { payload: Record<string, unknown> }} JsonContext */
/** @template T @typedef {(context: T) => unknown} Handle */
/** @typedef {{ method: 'GET', path: string | RegExp, handle: Handle<RequestContext>, early: boolean }} ReadRoute */
/** @typedef {{ method: 'POST', path: string | RegExp, input: 'json', handle: Handle<JsonContext>, before?: RouteGuard[], after?: RouteGuard[] }} JsonRoute */
/** @typedef {{ method: 'POST', path: string | RegExp, input: 'stream', contentType: string, extendedTimeout: boolean, handle: Handle<RequestContext> }} StreamRoute */
/** @typedef {ReadRoute | JsonRoute | StreamRoute} Route */

/** @returns {RegExp} @param {string} action */
export function projectPath(action) {
  // Internal action names are literal segments, including archive subpaths.
  return new RegExp('^/api/projects/([^/]+)/' + action.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
}

/** @param {string | RegExp} path @param {Handle<RequestContext>} handle @returns {ReadRoute} */
export function get(path, handle, { early = false } = {}) {
  return { method: 'GET', path, handle, early };
}

/** @param {string | RegExp} path @param {Handle<JsonContext>} handle @param {{before?: RouteGuard[], after?: RouteGuard[]}} [guards] @returns {JsonRoute} */
export function post(path, handle, guards = {}) {
  return { method: 'POST', path, input: 'json', handle, ...guards };
}

/** @param {string | RegExp} path @param {string} contentType @param {Handle<RequestContext>} handle @returns {StreamRoute} */
export function stream(path, contentType, handle, { extendedTimeout = false } = {}) {
  return { method: 'POST', path, input: 'stream', contentType, extendedTimeout, handle };
}

/** @param {string | string[] | undefined} provided @param {string} expected */
function tokenMatches(provided, expected) {
  if (typeof provided !== 'string') return false;
  const left = Buffer.from(provided, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

/** @param {Route[]} routes @param {string | undefined} method @param {string} pathname */
function match(routes, method, pathname) {
  for (const route of routes) {
    if (route.method !== method) continue;
    if (typeof route.path === 'string') {
      if (route.path === pathname) return { route, params: [] };
    } else {
      const segments = route.path.exec(pathname);
      if (segments) return { route, params: segments.slice(1) };
    }
  }
  return { route: undefined, params: [] };
}

/**
 * @param {object} options
 * @param {Route[]} options.routes
 * @param {string} options.token
 * @param {number} options.ordinaryTimeout
 * @param {number} options.archiveTimeout
 * @param {() => Promise<unknown>} options.ready
 * @param {() => boolean} options.closing
 * @param {Record<RouteGuard, () => ApiErrorPayload | string | undefined>} options.guards
 * @param {(req: IncomingMessage, res: ServerResponse, pathname: string) => Promise<boolean>} options.serveAsset
 * @param {(error: unknown, context: { method: string | undefined, pathname: string }) => void} [options.onError]
 * @returns {(req: IncomingMessage, res: ServerResponse) => Promise<unknown>}
 */
export function createRequestHandler({
  routes,
  token,
  ordinaryTimeout,
  archiveTimeout,
  ready,
  closing,
  guards,
  serveAsset,
  onError
}) {
  /** @param {RouteGuard[]} [names] */
  function blocked(names = []) {
    for (const name of names) {
      const message = guards[name]();
      if (message) return message;
    }
  }

  return async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    );
    const { host, origin } = req.headers;
    const validHosts = [`127.0.0.1:${req.socket.localPort}`, `localhost:${req.socket.localPort}`];
    if (!host || !validHosts.includes(host)) return send(res, 403, apiError('LOCAL_ONLY'));
    let pathname = req.url ?? '/';
    try {
      const url = new URL(pathname, 'http://' + host);
      pathname = url.pathname;
      const { route, params } = match(routes, req.method, url.pathname);
      const context = { req, res, url, params };
      const contentType =
        route?.method === 'POST' && route.input === 'stream' ? route.contentType : 'application/json';
      const validSource =
        (!origin || origin === 'http://' + host) && req.headers['content-type']?.split(';')[0] === contentType;
      const authorized = validSource && tokenMatches(req.headers['x-stackforge-token'], token);
      const extended = authorized && route?.method === 'POST' && route.input === 'stream' && route.extendedTimeout;
      limitRequestBody(req, res, extended ? archiveTimeout : ordinaryTimeout);
      if (route?.method === 'GET' && route.early) return await route.handle(context);

      await ready();
      if (res.writableEnded || res.destroyed) return;
      if (!route) {
        if (req.method === 'GET' && (await serveAsset(req, res, url.pathname))) return;
        return send(res, 404, apiError('NOT_FOUND'));
      }
      if (route.method === 'GET') return await route.handle(context);
      if (!authorized) {
        // This response is sent before any write handler runs, so the client can refresh its token and retry once.
        if (validSource) res.setHeader('X-StackForge-Write-Token', 'refresh');
        return send(res, 403, apiError('INVALID_ORIGIN'));
      }
      if (route.input === 'stream') return await route.handle(context);

      const before = blocked(route.before);
      if (before) return send(res, 409, typeof before === 'string' ? { error: before } : before);
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16_384) return send(res, 413, apiError('PAYLOAD_TOO_LARGE'));
        chunks.push(chunk);
      }
      if (closing()) return send(res, 409, apiError('SHUTTING_DOWN'));

      /** @type {Record<string, unknown>} */
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error();
      } catch {
        return send(res, 400, apiError('INVALID_JSON'));
      }
      const after = blocked(route.after);
      if (after) return send(res, 409, typeof after === 'string' ? { error: after } : after);
      return await route.handle({ ...context, payload });
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      const name = error instanceof Error ? error.name : undefined;
      const clientClosed =
        res.writableEnded ||
        res.destroyed ||
        Boolean(req.destroyed) ||
        code === 'ERR_STREAM_PREMATURE_CLOSE' ||
        code === 'ECONNRESET' ||
        name === 'AbortError';
      if (!clientClosed) {
        try {
          onError?.(error, { method: req.method, pathname });
        } catch {
          /* ignore diagnostic logging failures */
        }
      }
      if (res.writableEnded || res.destroyed) return;
      if (res.headersSent) return res.destroy();
      return send(res, 500, apiError('INTERNAL_ERROR'));
    }
  };
}
