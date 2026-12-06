// @ts-check

/**
 * Canonical API error codes paired with their English templates.
 * Frontend `public/shared/message-codes.js` maintains matching localized translations.
 */
export const API_ERRORS = /** @type {const} */ ({
  LOCAL_ONLY: 'Only local addresses are allowed.',
  NOT_FOUND: 'Page not found.',
  INVALID_ORIGIN: 'Invalid request origin. Refresh the local page and retry.',
  PAYLOAD_TOO_LARGE: 'The request body is too large.',
  SHUTTING_DOWN: 'StackForge is shutting down.',
  INVALID_JSON: 'Invalid JSON request.',
  INTERNAL_ERROR: 'StackForge could not complete this request. Try again.',
  UPLOAD_TIMEOUT: 'The request upload timed out. Try again.',
  TASK_RUNNING: 'A task is running. Wait or cancel it.',
  CLONE_RUNNING: 'Wait for the GitHub clone to finish.',
  REMOVAL_RUNNING: 'Wait for the project to finish moving to the trash.',
  WORKSPACE_BUSY: 'Wait for StackForge to finish its current task.',
  PROJECT_NOT_FOUND: 'This project was not found in StackForge.',
  PROJECT_REGISTRATION_CHANGED: 'The project registration has changed. Refresh Projects and try again.',
  DIAGNOSTIC_SOURCE_REQUIRED: 'Choose an operation for the diagnostic report.',
  JOB_NOT_FOUND: 'Cannot find this creation task.',
  TASK_CANCEL_REQUIRED: 'Choose a task to cancel.',
  TASK_CANCEL_UNCONFIRMED: 'Could not confirm cancellation. Refresh Tasks to check its status.',
  TASK_NOT_CANCELLABLE: 'This task is no longer cancellable. Refresh Tasks to check its status.'
});

/** @typedef {keyof typeof API_ERRORS} ApiErrorCode */
/** @typedef {Record<string, string | number>} ApiErrorParams */
/** @typedef {{ error: string, code: ApiErrorCode, params?: ApiErrorParams, [key: string]: unknown }} ApiErrorPayload */

/**
 * Format an API error payload with a machine-readable code while preserving `error` for compatibility.
 * @param {ApiErrorCode} code
 * @param {ApiErrorParams} [params]
 * @param {Record<string, unknown>} [extra]
 * @returns {ApiErrorPayload}
 */
export function apiError(code, params, extra) {
  /** @type {string} */
  const template = API_ERRORS[code];
  const error = params ? template.replace(/\{(\w+)\}/g, (match, name) => String(params[name] ?? match)) : template;
  return {
    ...extra,
    error,
    code,
    ...(params && Object.keys(params).length > 0 ? { params } : {})
  };
}
