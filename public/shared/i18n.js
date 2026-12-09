import { messageCodes } from './message-codes.js';
import { startTaskNotices } from './task-notices.js';

/** @typedef {{ code: string, params?: Record<string, string | number | LocalizableText>, fallback?: string }} MessageDescriptor */
/** @typedef {string | MessageDescriptor} LocalizableText */

export const normalizeLocale = value => (value === 'zh-CN' ? 'zh-CN' : 'en');
let locale = 'en';
const han = /\p{Script=Han}/u;
const bindings = new Map();
let cleanupPending = false;
const exact = new Map();
const prefixPatterns = new Map();
const suffixPatterns = new Map();
const unanchoredPatterns = [];
let patternIndex = 0;
let catalogLoaded = false;
let catalogPromise;
let activeRender;
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function addPattern(index, key, pattern) {
  const bucket = index.get(key) ?? [];
  bucket.push(pattern);
  index.set(key, bucket);
}

function indexCatalog(entries) {
  if (catalogLoaded) return;
  for (const [zh, en] of entries) {
    for (const source of [zh, en]) {
      exact.set(source, { en, 'zh-CN': zh });
      if (!source.includes('{')) continue;
      const names = [];
      const pieces = source.split(/(\{\w+\})/g).map(piece => {
        if (!/^\{\w+\}$/.test(piece)) return escape(piece);
        names.push(piece.slice(1, -1));
        return '(.+?)';
      });
      const prefix = source.split(/\{\w+\}/, 1)[0];
      const suffix = source.split(/\{\w+\}/).at(-1);
      const pattern = {
        regex: new RegExp('^' + pieces.join('') + '$', 's'),
        names,
        en,
        'zh-CN': zh,
        specificity: source.replace(/\{\w+\}/g, '').length,
        order: patternIndex++
      };
      if (prefix) addPattern(prefixPatterns, prefix[0], { ...pattern, anchor: prefix });
      else if (suffix) addPattern(suffixPatterns, suffix.at(-1), { ...pattern, anchor: suffix });
      else unanchoredPatterns.push(pattern);
    }
  }
  catalogLoaded = true;
}

export function ensureCatalog() {
  if (catalogLoaded) return Promise.resolve();
  catalogPromise ??= import('./messages.js')
    .then(({ messages }) => {
      indexCatalog(messages);
      activeRender?.();
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('stackforge:i18n-ready'));
    })
    .catch(error => {
      catalogPromise = undefined;
      throw error;
    });
  return catalogPromise;
}

if (typeof document === 'undefined') await ensureCatalog();

function messagePatterns(value) {
  const candidates = [...unanchoredPatterns];
  for (const pattern of prefixPatterns.get(value[0]) ?? []) {
    if (value.startsWith(pattern.anchor)) candidates.push(pattern);
  }
  for (const pattern of suffixPatterns.get(value.at(-1)) ?? []) {
    if (value.endsWith(pattern.anchor)) candidates.push(pattern);
  }
  return candidates.sort((a, b) => b.specificity - a.specificity || a.order - b.order);
}

function formatParams(template, params, language, depth) {
  if (!params || !template.includes('{')) return template;
  return template.replace(/\{(\w+)\}/g, (match, name) => {
    if (!Object.hasOwn(params, name)) return match;
    const value = params[name];
    if (value && typeof value === 'object') {
      return depth < 5
        ? translate(/** @type {LocalizableText} */ (value), language, depth + 1)
        : String(/** @type {{ fallback?: unknown }} */ (value).fallback ?? '');
    }
    if (typeof value === 'string' && ['message', 'error'].includes(name) && depth < 5) {
      return translate(value, language, depth + 1);
    }
    return String(value);
  });
}

// Recognize both languages so task records from earlier versions remain readable.
// Unknown strings (including external CLI output) pass through unchanged.
/** @param {LocalizableText | Error | null | undefined} value @param {string} [language] @param {number} [depth] @returns {string} */
export function translate(value, language = locale, depth = 0) {
  if (!value) return '';
  language = normalizeLocale(language);
  if (typeof value === 'object') {
    const descriptor = /** @type {{ code?: unknown, params?: unknown, fallback?: unknown, message?: unknown }} */ (
      value
    );
    if (typeof descriptor.code === 'string' && Object.hasOwn(messageCodes, descriptor.code)) {
      const entry = messageCodes[descriptor.code];
      const template = entry[language] ?? entry.en;
      const params =
        descriptor.params && typeof descriptor.params === 'object' && !Array.isArray(descriptor.params)
          ? /** @type {Record<string, unknown>} */ (descriptor.params)
          : undefined;
      return formatParams(template, params, language, depth);
    }
    const fallback =
      typeof descriptor.fallback === 'string'
        ? descriptor.fallback
        : typeof descriptor.message === 'string'
          ? descriptor.message
          : '';
    return fallback ? translate(fallback, language, depth) : '';
  }
  if (typeof value !== 'string') return '';
  if (!catalogLoaded) {
    if (language === 'zh-CN' || han.test(value)) void ensureCatalog().catch(() => {});
    return value;
  }
  if (exact.has(value) && !value.includes('{')) return exact.get(value)[language];
  if (depth < 5)
    for (const pattern of messagePatterns(value)) {
      const match = value.match(pattern.regex);
      if (!match) continue;
      const args = Object.fromEntries(
        pattern.names.map((name, index) => [
          name,
          ['message', 'error'].includes(name) ? translate(match[index + 1], language, depth + 1) : match[index + 1]
        ])
      );
      return pattern[language].replace(/\{(\w+)\}/g, (_, name) => args[name]);
    }
  if (value.includes('\n'))
    return value
      .split('\n')
      .map(line => translate(line, language, depth + 1))
      .join('\n');
  return value;
}

const renderText = source =>
  Array.isArray(source)
    ? source
        .filter(Boolean)
        .map(value => translate(value))
        .join(' · ')
    : translate(source);

/** @param {Element} element @param {LocalizableText | LocalizableText[]} source */
export function setText(element, source) {
  bindings.set(element, source);
  element.textContent = renderText(source);
  if (bindings.size > 500 && !cleanupPending) {
    cleanupPending = true;
    queueMicrotask(() => {
      for (const item of bindings.keys()) if (!item.isConnected) bindings.delete(item);
      cleanupPending = false;
    });
  }
}

/** @param {HTMLElement} element @param {LocalizableText | LocalizableText[]} [message] */
export function showMessage(element, message = '') {
  if (typeof message === 'string') {
    if (element.dataset.message === message) return;
    element.dataset.message = message;
  } else {
    delete element.dataset.message;
  }
  setText(element, message);
}

/** @param {Document | DocumentFragment | Element} [root] */
export function applyI18n(root = document) {
  const update = element => {
    if (element instanceof HTMLElement && element.dataset.i18n !== undefined) {
      element.textContent = translate(element.dataset.i18n);
    }
    for (const attribute of ['placeholder', 'aria-label', 'content']) {
      const key = element.getAttribute(`data-i18n-${attribute}`);
      if (key !== null) element.setAttribute(attribute, translate(key));
    }
  };
  if (root instanceof Element) update(root);
  for (const element of root.querySelectorAll(
    '[data-i18n], [data-i18n-placeholder], [data-i18n-aria-label], [data-i18n-content]'
  )) {
    update(element);
  }
}

export function setupI18n() {
  try {
    locale = normalizeLocale(localStorage.getItem('stackforge.language'));
  } catch {
    locale = 'en';
  }
  const select = /** @type {HTMLSelectElement | null} */ (document.querySelector('#language'));
  function render() {
    document.documentElement.lang = locale;
    if (select) select.value = locale;
    if (locale === 'zh-CN' && !catalogLoaded) {
      void ensureCatalog().catch(() => {});
      return;
    }
    applyI18n(document);
    for (const [element, source] of bindings) {
      if (element.isConnected) element.textContent = renderText(source);
      else bindings.delete(element);
    }
  }
  activeRender = render;
  select?.addEventListener('change', () => {
    locale = normalizeLocale(select.value);
    try {
      localStorage.setItem('stackforge.language', locale);
    } catch {
      /* switching still works without storage */
    }
    render();
  });
  window.addEventListener('storage', event => {
    if (event.key !== 'stackforge.language' || !select) return;
    select.value = normalizeLocale(event.newValue);
    select.dispatchEvent(new Event('change'));
  });
  render();
  startTaskNotices(setText);
}
