// @ts-check
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import metadata from '../../package.json' with { type: 'json' };
import { renderWorkspace } from './workspace-layout.mjs';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {{ body: Buffer, contentType: string, etag: string, cacheControl: string }} CachedAsset */

const assets = new Map([
  ['/', 'create/index.html'],
  ['/dashboard', 'dashboard/index.html'],
  ['/dashboard.js', 'dashboard/page.js'],
  ['/dashboard/styles.css', 'dashboard/styles.css'],
  ['/environment', 'environment/index.html'],
  ['/environment.js', 'environment/page.js'],
  ['/environment/styles.css', 'environment/styles.css'],
  ['/integrations', 'integrations/index.html'],
  ['/integrations.js', 'integrations/page.js'],
  ['/integrations/styles.css', 'integrations/styles.css'],
  ['/settings', 'settings/index.html'],
  ['/settings.js', 'settings/page.js'],
  ['/settings/styles.css', 'settings/styles.css'],
  ['/projects', 'projects/index.html'],
  ['/tasks', 'tasks/index.html'],
  ['/tasks.js', 'tasks/page.js'],
  ['/tasks/styles.css', 'tasks/styles.css'],
  ['/app.js', 'create/page.js'],
  ['/preview.js', 'create/preview.js'],
  ['/templates.js', 'create/templates.js'],
  ['/task-runner.js', 'create/task-runner.js'],
  ['/projects.js', 'projects/page.js'],
  ['/projects/database.js', 'projects/database.js'],
  ['/projects/dialogs.js', 'projects/dialogs.js'],
  ['/projects/database/archives.js', 'projects/database/archives.js'],
  ['/projects/database/compose.js', 'projects/database/compose.js'],
  ['/projects/database/connections.js', 'projects/database/connections.js'],
  ['/projects/database/discovery.js', 'projects/database/discovery.js'],
  ['/projects/database/resources.js', 'projects/database/resources.js'],
  ['/projects/startup.js', 'projects/startup.js'],
  ['/projects/preflight.js', 'projects/preflight.js'],
  ['/projects/dependencies.js', 'projects/dependencies.js'],
  ['/projects/support-report.js', 'projects/support-report.js'],
  ['/projects/tools.js', 'projects/tools.js'],
  ['/projects/activity.js', 'projects/activity.js'],
  ['/projects/postgres-setup.js', 'projects/postgres-setup.js'],
  ['/projects/drizzle-preview.js', 'projects/drizzle-preview.js'],
  ['/projects/alembic-preview.js', 'projects/alembic-preview.js'],
  ['/projects/ef-core-preview.js', 'projects/ef-core-preview.js'],
  ['/projects/flyway-preview.js', 'projects/flyway-preview.js'],
  ['/projects/liquibase-preview.js', 'projects/liquibase-preview.js'],
  ['/projects/migration-source-preview.js', 'projects/migration-source-preview.js'],
  ['/projects/migration-history.js', 'projects/migration-history.js'],
  ['/projects/native-migration.js', 'projects/native-migration.js'],
  ['/projects/development-postgres.js', 'projects/development-postgres.js'],
  ['/projects/cloud-database.js', 'projects/cloud-database.js'],
  ['/api.js', 'shared/api.js'],
  ['/i18n.js', 'shared/i18n.js'],
  ['/local-ai.js', 'shared/local-ai.js'],
  ['/appearance.js', 'shared/appearance.js'],
  ['/task-notices.js', 'shared/task-notices.js'],
  ['/message-codes.js', 'shared/message-codes.js'],
  ['/messages.js', 'shared/messages.js'],
  ['/template-store.js', 'create/template-store.js'],
  ['/style.css', 'shared/base.css'],
  ['/projects/styles.css', 'projects/styles.css'],
  ['/plex-regular.ttf', 'fonts/plex-regular.ttf'],
  ['/plex-semibold.ttf', 'fonts/plex-semibold.ttf']
]);
/** @type {Record<string, string>} */
const contentTypes = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  ttf: 'font/ttf'
};
/** @type {Map<string, Promise<CachedAsset>>} */
const cache = new Map();

/** @param {string | string[] | undefined} header @param {string} etag */
function etagMatches(header, etag) {
  if (!header) return false;
  const raw = (Array.isArray(header) ? header.join(',') : header).trim();
  if (!raw) return false;
  if (raw === '*') return true;
  const normalized = etag.startsWith('W/') ? etag.slice(2) : etag;
  for (const part of raw.split(',')) {
    const candidate = part.trim();
    const target = candidate.startsWith('W/') ? candidate.slice(2) : candidate;
    if (target === normalized) return true;
  }
  return false;
}

/** @param {string} pathname @param {string} asset @returns {Promise<CachedAsset>} */
async function loadAsset(pathname, asset) {
  const extension = asset.split('.').at(-1) ?? '';
  const file = new URL('../../public/' + asset, import.meta.url);
  const body =
    extension === 'html'
      ? Buffer.from(await renderWorkspace(await readFile(file, 'utf8'), pathname, metadata.version), 'utf8')
      : await readFile(file);
  const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 24)}"`;
  const cacheControl = extension === 'ttf' ? 'public, max-age=31536000, immutable' : 'no-cache';
  return {
    body,
    contentType: contentTypes[extension] ?? 'application/octet-stream',
    etag,
    cacheControl
  };
}

/** @param {string} pathname @param {string} asset @returns {Promise<CachedAsset>} */
function getCachedAsset(pathname, asset) {
  let entry = cache.get(pathname);
  if (!entry) {
    entry = loadAsset(pathname, asset).catch(error => {
      cache.delete(pathname);
      throw error;
    });
    cache.set(pathname, entry);
  }
  return entry;
}

/**
 * @param {IncomingMessage} req
 * @param {ServerResponse} res
 * @param {string} pathname
 */
export async function serveAsset(req, res, pathname) {
  const asset = assets.get(pathname);
  if (!asset) return false;
  const entry =
    process.env.STACKFORGE_DEV === '1' ? await loadAsset(pathname, asset) : await getCachedAsset(pathname, asset);
  if (etagMatches(req.headers['if-none-match'], entry.etag)) {
    res.writeHead(304, { ETag: entry.etag, 'Cache-Control': entry.cacheControl });
    res.end();
    return true;
  }
  res.writeHead(200, {
    'Content-Type': entry.contentType,
    'Content-Length': entry.body.length,
    ETag: entry.etag,
    'Cache-Control': entry.cacheControl
  });
  res.end(entry.body);
  return true;
}
