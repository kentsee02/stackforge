import { apiError } from '../contracts/api-errors.mjs';
import { send } from './response.mjs';

export const standardRequestTimeout = 30_000;
export const archiveRequestTimeout = 600_000;

export function limitRequestBody(req, res, timeout) {
  if (req.complete) return;

  const timer = setTimeout(() => {
    if (req.complete || req.destroyed) return;
    if (res.headersSent || res.destroyed) {
      req.destroy();
      return;
    }
    // Flush the reply before destroying an unfinished request and its body reader.
    res.setHeader('Connection', 'close');
    res.once('finish', () => {
      if (!req.complete) req.destroy();
    });
    send(res, 408, apiError('UPLOAD_TIMEOUT'));
  }, timeout);
  timer.unref();

  const stop = () => {
    clearTimeout(timer);
    req.off('end', stop);
    req.off('close', stop);
  };
  req.once('end', stop);
  req.once('close', stop);
}
