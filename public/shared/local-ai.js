import { setText } from '/i18n.js';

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
  const label = aiElement('label');
  const select = aiElement('select');
  label.append(aiElement('span', 'Local Ollama model'), select);
  const refresh = aiElement('button', 'Refresh models', 'text-button');
  const submit = aiElement('button', panel.dataset.aiSubmit, 'secondary');
  const cancel = aiElement('button', 'Cancel', 'text-button');
  for (const button of [refresh, submit, cancel]) button.type = 'button';
  controls.append(label, refresh, submit, cancel);
  const status = aiElement('p', undefined, 'hint');
  status.setAttribute('role', 'status');
  const result = aiElement('div', undefined, 'ai-result');
  panel.append(controls, status, result);
  let pending;
  let disabled = false;
  let modelStatus;
  const disclosure = panel instanceof HTMLDetailsElement;
  const isOpen = () => !panel.hidden && (!disclosure || panel.open);

  function renderControls() {
    const busy = disabled || Boolean(pending);
    select.disabled = busy || !select.options.length;
    refresh.disabled = busy;
    submit.disabled = busy || !select.value;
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
    setText(status, modelStatus ?? '');
  }

  async function loadModels() {
    if (disabled || pending || !isOpen()) return;
    const controller = pending = new AbortController();
    setText(status, 'Looking for local models…');
    renderControls();
    try {
      const { models } = await json('/api/ai/models', { signal: controller.signal });
      if (pending !== controller) return;
      const previous = select.value;
      select.replaceChildren(...models.map(name => new Option(name, name)));
      if (models.includes(previous)) select.value = previous;
      modelStatus = models.length ? '' : 'Install a local model in Ollama, then refresh models.';
    } catch (error) {
      if (pending === controller) {
        select.replaceChildren();
        modelStatus = error.message;
      }
    } finally {
      if (pending === controller) {
        pending = undefined;
        setText(status, modelStatus);
        renderControls();
      }
    }
  }

  if (disclosure) panel.addEventListener('toggle', () => {
    if (isOpen()) void loadModels();
    else cancelRequest();
  });
  refresh.addEventListener('click', loadModels);
  cancel.addEventListener('click', () => {
    cancelRequest();
    setText(status, 'AI request cancelled.');
  });
  submit.addEventListener('click', async () => {
    if (disabled || pending || !select.value) return;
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
        body: JSON.stringify({ ...input, locale: document.documentElement.lang, model: select.value }) });
      if (pending !== controller) return;
      render(result, data);
      setText(status, 'AI suggestions are ready for review.');
    } catch (error) {
      if (pending === controller) setText(status, error.message);
    } finally {
      if (pending === controller) { pending = undefined; renderControls(); }
    }
  });
  renderControls();
  if (isOpen()) void loadModels();
  return {
    reset,
    setVisible(visible) {
      if (panel.hidden === !visible) return;
      panel.hidden = !visible;
      if (visible) void loadModels();
      else {
        if (disclosure) panel.open = false;
        reset();
      }
    },
    setDisabled(value) {
      disabled = value;
      renderControls();
      if (!disabled && modelStatus === undefined) void loadModels();
    }
  };
}
