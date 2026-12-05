import { join } from 'node:path';
import { createProjectClone } from '../projects/project-clone.mjs';
import { inspectRecordedProject } from '../projects/project-folder.mjs';
import { ProjectActionError } from '../projects/project-workflows.mjs';
import { addProjectLogSecrets, databaseRedactor } from '../database/security/secrets.mjs';
import { send } from './response.mjs';

const savedActions = new Set(['ports', 'check-config', 'startup', 'trash', 'remove', 'install-terminal']);

export function matchProjectAction(pathname) {
  return /^\/api\/projects\/([^/]+)\/(start|stop|startup|trash|remove|ports|prepare|install|install-cancel|install-terminal|diagnostic-report|database-start|database-stop|database-delete|database-local-check|database-initialization-plan|database-initialize|database-connection-config|database-postgres-setup|database-development|database-cloud|database-drizzle-preview|database-drizzle-apply|database-alembic-preview|database-ef-core-preview|database-flyway-preview|database-liquibase-preview|database-native-migration|database-local-status|database-remote-profile|database-sqlite-inspect|database-sqlite-create|run-check|check-cancel|check-config)$/.exec(pathname);
}

export function createProjectRoutes({ projects, queries, databaseRoutes, removals, isCreatingProject, clone, execute, ai, redact }) {
  const clones = createProjectClone({ clone, beforePromotion: projects.guardCloneReplacement,
    register: async (path, cloneInfo) => queries.describe(await projects.register(path, cloneInfo)) });

  async function get(res, url) {
    const reply = (status, value) => { send(res, status, value); return true; };
    if (url.pathname === '/api/projects') {
      return reply(200, { projects: await queries.list(url.searchParams.get('logs')) });
    }
    const projectView = /^\/api\/projects\/([^/]+)\/(activity|database|database-discovery|database-delete|database-development|database-cloud|checks|git|dependencies|startup-suggestions|startup-preflight|clone-prepare)$/.exec(url.pathname);
    if (projectView) {
      const [, id, view] = projectView;
      const project = projects.list().find(item => item.id === id);
      if (!project) return reply(404, { error: 'This project was not found in StackForge.' });
      try {
        if (view.startsWith('database')) { await databaseRoutes.view(res, project, view, url.searchParams); return true; }
        const result = await queries.inspect(project, view);
        if (view === 'startup-suggestions' && url.searchParams.get('ai') === '1') result.aiReview = ai.startupReview(project, result);
        return reply(200, result);
      } catch (error) {
        const projectRedactor = databaseRedactor();
        try {
          const { directory } = await inspectRecordedProject(project);
          const folders = ['', 'frontend', 'backend'].map(folder => join(directory, folder));
          await Promise.all(folders.map(folder => addProjectLogSecrets(projectRedactor, folder)));
        } catch { /* General redaction still applies when the recorded folder cannot be read. */ }
        const message = redact(projectRedactor.text(error.message)).split('\n')[0].trim();
        return reply(409, { error: message });
      }
    }
    return false;
  }

  async function post(req, res, pathname, projectAction, payload) {
    if (pathname === '/api/projects/clone-cancel') {
      try { clones.cancel(payload.requestId); }
      catch (error) { return send(res, 409, { error: error.message }); }
      return send(res, 202, { cancelling: true });
    }
    if (pathname === '/api/projects/clone') {
      if (isCreatingProject() || removals.size) return send(res, 409, { error: 'Wait for StackForge to finish its current task.' });
      const { requestId } = payload;
      if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId))) {
        return send(res, 400, { error: 'Invalid JSON request.' });
      }
      const task = clones.start(payload);
      res.once('close', () => { if (!res.writableFinished) task.cancelIfPending(); });
      try {
        const project = await task.done;
        if (!res.destroyed) return send(res, 201, project);
      } catch (error) {
        if (!res.destroyed) return send(res, 409, { error: error.name === 'AbortError' ? 'Cloning cancelled.' : error.message });
      }
      return;
    }
    if (pathname === '/api/projects/import') {
      if (isCreatingProject()) return send(res, 409, { error: 'Wait for StackForge to finish its current task.' });
      try { return send(res, 201, await queries.describe(await projects.register(payload.path))); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    const [, id, action] = projectAction;
    const project = projects.list().find(item => item.id === id);
    if (!project) return send(res, 404, { error: 'This project was not found in StackForge.' });
    if (action === 'diagnostic-report') {
      if (!['install', 'startup'].includes(payload.source)) return send(res, 400, { error: 'Choose an operation for the diagnostic report.' });
      const report = await queries.supportReport(project, payload.source);
      if (!projects.list().some(item => item.id === id && item.path === project.path)) {
        return send(res, 409, { error: 'The project registration has changed. Refresh Projects and try again.' });
      }
      return send(res, 200, { report, aiReview: ai.diagnosticReview(project, payload.source, report) });
    }
    if (await databaseRoutes.action(res, project, action, payload)) return;
    if (!projects.list().some(item => item.id === id && item.path === project.path)) {
      return send(res, 409, { error: 'The project registration has changed. Refresh Projects and try again.' });
    }
    try { return send(res, savedActions.has(action) ? 200 : 202, await execute(project, action, payload)); }
    catch (error) {
      if (!(error instanceof ProjectActionError)) throw error;
      return send(res, error.invalid ? 400 : 409, { error: error.message, diagnostic: error.diagnostic });
    }
  }

  return { get, post, get cloning() { return clones.active; }, shutdown: clones.shutdown };
}
