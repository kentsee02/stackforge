import { messages } from './messages.js';
import { startTaskNotices } from './task-notices.js';

export const normalizeLocale = value => (value === 'zh-CN' ? 'zh-CN' : 'en');
let locale = 'en';
const bindings = new Map();
let cleanupPending = false;
const exact = new Map();
const prefixPatterns = new Map();
const suffixPatterns = new Map();
const unanchoredPatterns = [];
let patternIndex = 0;
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

for (const [zh, en] of messages) {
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

function addPattern(index, key, pattern) {
  const bucket = index.get(key) ?? [];
  bucket.push(pattern);
  index.set(key, bucket);
}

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

// Recognize both languages so task records from earlier versions remain readable.
// Unknown strings (including external CLI output) pass through unchanged.
export function translate(value, language = locale, depth = 0) {
  if (typeof value !== 'string' || !value) return value ?? '';
  language = normalizeLocale(language);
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

export function setText(element, source) {
  bindings.set(element, source);
  element.textContent = renderText(source);
  if (bindings.size > 500 && !cleanupPending) {
    cleanupPending = true;
    queueMicrotask(() => {
      for (const element of bindings.keys()) if (!element.isConnected) bindings.delete(element);
      cleanupPending = false;
    });
  }
}

/** @param {HTMLElement} element @param {string | string[]} [message] */
export function showMessage(element, message = '') {
  if (Array.isArray(message)) delete element.dataset.message;
  else {
    if (element.dataset.message === message) return;
    element.dataset.message = message;
  }
  setText(element, message);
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
    select.value = locale;
    for (const element of document.querySelectorAll('[data-i18n]'))
      if (element instanceof HTMLElement) element.textContent = translate(element.dataset.i18n);
    for (const attribute of ['placeholder', 'aria-label', 'content']) {
      for (const element of document.querySelectorAll(`[data-i18n-${attribute}]`))
        element.setAttribute(attribute, translate(element.getAttribute(`data-i18n-${attribute}`)));
    }
    for (const [element, source] of bindings) {
      if (element.isConnected) element.textContent = renderText(source);
      else bindings.delete(element);
    }
  }
  select.addEventListener('change', () => {
    locale = normalizeLocale(select.value);
    try {
      localStorage.setItem('stackforge.language', locale);
    } catch {
      /* switching still works without storage */
    }
    render();
  });
  window.addEventListener('storage', event => {
    if (event.key !== 'stackforge.language') return;
    select.value = normalizeLocale(event.newValue);
    select.dispatchEvent(new Event('change'));
  });
  render();
  startTaskNotices(setText);
}
