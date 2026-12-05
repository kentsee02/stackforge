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

  function renderControls() {
    select.disabled = Boolean(pending) || !select.options.length;
    refresh.disabled = Boolean(pending);
    submit.disabled = Boolean(pending) || !select.value;
    cancel.hidden = !pending;
  }

  function cancelRequest() {
    if (!pending) return;
    pending.abort();
    pending = undefined;
    setText(status, 'AI request cancelled.');
    renderControls();
  }

  async function loadModels() {
    if (pending) return;
    const controller = pending = new AbortController();
    setText(status, 'Looking for local models…');
    renderControls();
    try {
      const { models } = await json('/api/ai/models', { signal: controller.signal });
      if (pending !== controller) return;
      const previous = select.value;
      select.replaceChildren(...models.map(name => new Option(name, name)));
      if (models.includes(previous)) select.value = previous;
      setText(status, models.length ? '' : 'Install a local model in Ollama, then refresh models.');
    } catch (error) {
      if (pending === controller) {
        select.replaceChildren();
        setText(status, error.message);
      }
    } finally {
      if (pending === controller) { pending = undefined; renderControls(); }
    }
  }

  panel.addEventListener('toggle', () => {
    if (panel.open) void loadModels();
    else cancelRequest();
  });
  refresh.addEventListener('click', loadModels);
  cancel.addEventListener('click', cancelRequest);
  submit.addEventListener('click', async () => {
    if (pending || !select.value) return;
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
  return {
    reset() {
      cancelRequest();
      panel.open = false;
      result.replaceChildren();
      setText(status, '');
    }
  };
}
