import { apiError } from '../contracts/api-errors.mjs';
import { validateOptions } from '../generation/catalog.mjs';
import { get, post } from './router.mjs';
import { send } from './response.mjs';

const missingJob = apiError('JOB_NOT_FOUND');
const jobAction = action => new RegExp('^/api/jobs/([^/]+)/' + action + '$');

export function createGenerationRoutes({ jobs, check, desktop }) {
  /** @param {(id: string) => Promise<unknown>} run @returns {import('./router.mjs').Handle<import('./router.mjs').JsonContext>} */
  const mutateJob =
    run =>
    async ({ res, params: [id] }) => {
      try {
        await run(id);
        return send(res, 202, { id });
      } catch (error) {
        return send(res, 400, { error: error.message });
      }
    };

  function generationOptions(run) {
    return async ({ res, payload }) => {
      let input;
      try {
        input = validateOptions(payload);
      } catch (error) {
        return send(res, 400, { error: error.message });
      }
      return run(res, input);
    };
  }

  return [
    get('/api/jobs', ({ res }) => send(res, 200, jobs.list())),
    get(/^\/api\/jobs\/(.*)$/, ({ res, params: [id] }) => {
      const job = jobs.view(id);
      return send(res, job ? 200 : 404, job ?? missingJob);
    }),
    post(
      jobAction('open'),
      async ({ res, params: [id], payload }) => {
        if (!jobs.view(id)) return send(res, 404, missingJob);
        try {
          await jobs.openProject(id, payload.action, (...args) => desktop.openProject(...args));
          return send(res, 200, { requested: true });
        } catch (error) {
          return send(res, 400, { error: error.message });
        }
      },
      { after: ['removals'] }
    ),
    post(
      jobAction('publish'),
      mutateJob(id => jobs.retry(id, true)),
      { before: ['creation'], after: ['removals'] }
    ),
    post(
      jobAction('retry'),
      mutateJob(id => jobs.retry(id, false)),
      { before: ['creation'], after: ['clone', 'removals'] }
    ),
    post(
      jobAction('cancel'),
      mutateJob(id => jobs.cancel(id))
    ),
    post(
      '/api/checks',
      generationOptions(async (res, input) => send(res, 200, await check(input)))
    ),
    post(
      '/api/projects',
      generationOptions(async (res, input) => {
        try {
          return send(res, 202, { id: await jobs.create(input) });
        } catch (error) {
          return send(res, 409, { error: error.message });
        }
      }),
      { before: ['creation'], after: ['clone', 'removals'] }
    )
  ];
}
