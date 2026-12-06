import { get, post } from './router.mjs';
import { send } from './response.mjs';

export function createAiRoutes({ ai, localModel, settings }) {
  return [
    get('/api/ai/models', async ({ res }) => {
      try {
        return send(res, 200, { models: await ai.models() });
      } catch (error) {
        return send(res, 409, { error: error.message });
      }
    }),
    get('/api/ai/settings', async ({ res, url }) => {
      const model = settings.value.aiModel ?? null;
      const withModels = url.searchParams.get('models') === '1';
      if (!model && !withModels) return send(res, 200, { model, status: 'unconfigured' });
      try {
        const models = await ai.models();
        let status = models.length ? 'unconfigured' : 'empty';
        if (model) {
          try {
            await localModel.verify(model, undefined, models);
            status = 'ready';
          } catch {
            status = 'missing';
          }
        }
        return send(res, 200, { model, status, ...(withModels && { models }) });
      } catch {
        return send(res, 200, { model, status: 'offline', ...(withModels && { models: [] }) });
      }
    }),
    post('/api/ai/settings', async ({ res, payload }) => {
      const { model } = payload;
      if (model !== null && (typeof model !== 'string' || !model || model.length > 96)) {
        return send(res, 400, { error: 'Choose an installed local Ollama model.' });
      }
      try {
        if (model !== null) await localModel.verify(model);
      } catch (error) {
        return send(res, 409, { error: error.message });
      }
      await settings.saveAiModel(model);
      return send(res, 200, { model });
    }),
    ...['diagnosis', 'stack', 'startup'].map(action =>
      post('/api/ai/' + action, async ({ res, payload }) => {
        const model = settings.value.aiModel;
        if (!model) return send(res, 409, { error: 'Choose a default model in Local AI settings.' });
        const controller = new AbortController();
        res.once('close', () => {
          if (!res.writableFinished) controller.abort();
        });
        try {
          const result = await ai.analyze(action, { ...payload, model }, controller.signal);
          if (!res.destroyed) return send(res, 200, result);
        } catch (error) {
          if (!res.destroyed) return send(res, 409, { error: error.message });
        }
      })
    )
  ];
}
