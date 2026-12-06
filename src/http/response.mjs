// @ts-check

/** @typedef {Record<string, unknown> | readonly unknown[]} JsonResponse */

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {JsonResponse} value
 */
export function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
