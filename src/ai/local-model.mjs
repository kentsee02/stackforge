import { Agent, request } from 'node:http';

const unavailable = 'Start Ollama locally and try again.';
const modelMissing = 'Choose an installed local Ollama model.';
const invalid = 'The model response could not be used. Try another local model.';
const modelName = /^[a-z\d][a-z\d._-]*(?:\/[a-z\d][a-z\d._-]*)?(?::[a-z\d][a-z\d._-]*)?$/i;

async function readJson(response, limit) {
  if (response.statusCode !== 200) {
    response.destroy();
    throw new Error();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    if ((size += chunk.length) > limit) throw new Error();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function localOllama(port = Number(process.env.STACKFORGE_OLLAMA_PORT || 11434)) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) port = 11434;
  const agent = new Agent({ keepAlive: false });
  let busy = false;

  async function call(path, signal, body, timeout = 5000) {
    const timer = AbortSignal.timeout(timeout);
    const requestSignal = signal ? AbortSignal.any([signal, timer]) : timer;
    const payload = body ? JSON.stringify(body) : undefined;
    try {
      const response = await new Promise((resolve, reject) => {
        const connection = request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/api/' + path,
            agent,
            signal: requestSignal,
            ...(payload && {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
            })
          },
          resolve
        );
        connection.once('error', reject);
        connection.end(payload);
      });
      return await readJson(response, 384 * 1024);
    } catch (error) {
      throw requestSignal.reason ?? error;
    }
  }

  async function list(signal) {
    const { models } = await call('tags', signal);
    if (!Array.isArray(models)) throw new Error(unavailable);
    return [
      ...new Set(
        models
          .filter(
            item =>
              typeof item?.name === 'string' &&
              item.name.length <= 96 &&
              modelName.test(item.name) &&
              !/[:-]cloud$/i.test(item.name) &&
              !item.remote_host &&
              !item.remote_model &&
              item.details?.format === 'gguf' &&
              Number.isSafeInteger(item.size) &&
              item.size > 0
          )
          .map(item => item.name)
      )
    ]
      .sort()
      .slice(0, 50);
  }

  async function models(signal) {
    try {
      return await list(signal);
    } catch (error) {
      if ((error instanceof Error && error.name === 'AbortError') || signal?.aborted) throw error;
      throw new Error(unavailable);
    }
  }

  async function verify(model, signal, available) {
    if (!(available ?? (await models(signal))).includes(model)) throw new Error(modelMissing);
    let info;
    try {
      info = await call('show', signal, { model });
    } catch (error) {
      if ((error instanceof Error && error.name === 'AbortError') || signal?.aborted) throw error;
      throw new Error(modelMissing);
    }
    if (
      info?.remote_host ||
      info?.remote_model ||
      info?.details?.format !== 'gguf' ||
      (Array.isArray(info.capabilities) && !info.capabilities.includes('completion'))
    )
      throw new Error(modelMissing);
  }

  return {
    models,
    verify,
    async ask(model, system, input, format, signal) {
      if (busy) throw new Error('Wait for the current AI request to finish.');
      busy = true;
      try {
        await verify(model, signal);
        try {
          const result = await call(
            'chat',
            signal,
            {
              model,
              stream: false,
              think: false,
              format,
              options: { temperature: 0, num_predict: 900 },
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: JSON.stringify(input) }
              ]
            },
            180_000
          );
          if (
            result?.done !== true ||
            result.done_reason === 'length' ||
            typeof result.message?.content !== 'string' ||
            result.message.content.length > 12000
          )
            throw new Error();
          return JSON.parse(result.message.content);
        } catch (error) {
          if ((error instanceof Error && error.name === 'AbortError') || signal?.aborted) throw error;
          if (error instanceof Error && error.name === 'TimeoutError')
            throw new Error('The local model timed out. Try a smaller model.');
          throw new Error(invalid);
        }
      } finally {
        busy = false;
      }
    }
  };
}
