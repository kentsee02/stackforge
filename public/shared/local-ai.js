import { setText } from '/i18n.js';

export const aiSettingsChangeKey = 'stackforge.ai-settings-changed';
export const aiConfigurationMessages = {
  unconfigured: 'Choose a default model in Local AI settings.',
  offline: 'Start Ollama locally and try again.',
  empty: 'Install a local model in Ollama, then refresh models.',
  missing: 'The saved AI model is unavailable. Choose another model.',
  unknown: 'Could not check local AI settings. Open settings and try again.'
};

async function json(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'The local AI request failed.');
  return data;
}

export function aiElement(tag, message, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (message) setText(element, message);
  return element;
}

export function localAi(panel, kind, readInput, render) {
  const controls = aiElement('div', undefined, 'ai-controls');
  const submit = aiElement('button', panel.dataset.aiSubmit, 'secondary');
  const cancel = aiElement('button', 'Cancel', 'text-button');
  const settings = aiElement('a', 'AI settings', 'text-button');
  settings.href = '/settings#local-ai-settings';
  settings.target = '_blank';
  settings.rel = 'noopener';
  for (const button of [submit, cancel]) button.type = 'button';
  controls.append(submit, cancel, settings);
  const status = aiElement('p', undefined, 'hint');
  status.setAttribute('role', 'status');
  const result = aiElement('div', undefined, 'ai-result');
  panel.append(controls, status, result);
  let pending;
  let disabled = false;
  let configuration;
  const disclosure = panel instanceof HTMLDetailsElement;
  const isOpen = () => !panel.hidden && (!disclosure || panel.open);

  function renderControls() {
    submit.disabled = disabled || Boolean(pending) || configuration?.status !== 'ready';
    cancel.hidden = !pending;
  }

  function cancelRequest() {
    if (!pending) return;
    pending.abort();
    pending = undefined;
    renderControls();
  }

  function reset() {
    cancelRequest();
    result.replaceChildren();
    showConfiguration();
  }

  function showConfiguration() {
    setText(status, configuration?.status === 'ready' ? `Using local model ${configuration.model}.` :
      aiConfigurationMessages[configuration?.status] ?? '');
  }

  async function loadConfiguration() {
    if (disabled || pending || !isOpen()) return;
    const controller = pending = new AbortController();
    setText(status, 'Checking local AI settings…');
    renderControls();
    try {
      const next = await json('/api/ai/settings', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]) });
      if (pending === controller) configuration = next;
    } catch {
      if (pending === controller) configuration = { status: 'unknown' };
    } finally {
      if (pending === controller) {
        pending = undefined;
        showConfiguration();
        renderControls();
      }
    }
  }

  if (disclosure) panel.addEventListener('toggle', () => {
    if (isOpen()) void loadConfiguration();
    else cancelRequest();
  });
  window.addEventListener('focus', loadConfiguration);
  window.addEventListener('pageshow', event => { if (event.persisted) void loadConfiguration(); });
  window.addEventListener('storage', event => { if (event.key === aiSettingsChangeKey) void loadConfiguration(); });
  cancel.addEventListener('click', () => {
    cancelRequest();
    setText(status, 'AI request cancelled.');
  });
  submit.addEventListener('click', async () => {
    if (disabled || pending || configuration?.status !== 'ready') return;
    const input = readInput();
    if (!input) { setText(status, panel.dataset.aiMissing); return; }
    const controller = pending = new AbortController();
    result.replaceChildren();
    setText(status, 'Waiting for the local model…');
    renderControls();
    try {
      const { token } = await json('/api/state', { signal: controller.signal });
      const data = await json('/api/ai/' + kind, { method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'X-StackForge-Token': token },
        body: JSON.stringify({ ...input, locale: document.documentElement.lang }) });
      if (pending !== controller) return;
      render(result, data);
      setText(status, 'AI suggestions are ready for review.');
    } catch (error) {
      if (pending === controller) {
        const stale = error.message === aiConfigurationMessages.unconfigured ? 'unconfigured' :
          error.message === aiConfigurationMessages.offline ? 'offline' :
            error.message === 'Choose an installed local Ollama model.' ? 'missing' : undefined;
        if (stale) { configuration = { status: stale }; showConfiguration(); }
        else setText(status, error.message);
      }
    } finally {
      if (pending === controller) { pending = undefined; renderControls(); }
    }
  });
  renderControls();
  if (isOpen()) void loadConfiguration();
  return {
    reset,
    setVisible(visible) {
      if (panel.hidden === !visible) return;
      panel.hidden = !visible;
      if (visible) void loadConfiguration();
      else {
        if (disclosure) panel.open = false;
        reset();
      }
    },
    setDisabled(value) {
      disabled = value;
      renderControls();
      if (!disabled && !configuration) void loadConfiguration();
    }
  };
}
