import { errorMessage } from '/api.js';
import { setText } from '/i18n.js';
import { normalizeTemplate, parseTemplateFile } from './template-store.js';

export function createTemplatesController({ $, readOptions, getState, isRunning, onApplyTemplate }) {
  let templates = [];

  function templateMessage(message, error = false) {
    setText($('#template-message'), message);
    $('#template-message').dataset.status = error ? 'error' : 'ok';
  }

  function refreshTemplates(selected = '') {
    const select = $('#saved-template');
    const placeholder = document.createElement('option');
    placeholder.value = '';
    setText(placeholder, templates.length ? 'Choose a template' : 'No saved templates yet');
    select.replaceChildren(
      placeholder,
      ...templates.map(item => {
        const option = document.createElement('option');
        option.value = item.name;
        option.textContent = item.name;
        return option;
      })
    );
    select.value = selected;
    $('#delete-template').disabled = isRunning() || !select.value;
    $('#export-templates').disabled = isRunning() || !templates.length;
  }

  function persistTemplates(next, selected = '') {
    localStorage.setItem(
      'stackforge.templates',
      JSON.stringify({ format: 'stackforge-presets', version: 1, templates: next })
    );
    templates = next;
    refreshTemplates(selected);
  }

  function loadStoredTemplates() {
    try {
      const stored = localStorage.getItem('stackforge.templates');
      if (stored) templates = parseTemplateFile(stored, getState().catalog);
    } catch {
      templateMessage('Cannot read saved templates. Import a backup to restore them.', true);
    }
    refreshTemplates();
  }

  $('#saved-template').addEventListener('change', () => {
    const item = templates.find(candidate => candidate.name === $('#saved-template').value);
    $('#delete-template').disabled = !item;
    if (item) {
      onApplyTemplate(item.config);
      $('#template-name').value = item.name;
      templateMessage(`Applied “${item.name}”. GitHub publishing is off.`);
    }
  });

  $('#save-template').addEventListener('click', () => {
    try {
      const item = normalizeTemplate(
        { name: $('#template-name').value, config: readOptions() },
        getState().catalog
      );
      if (templates.length >= 20 && !templates.some(old => old.name === item.name))
        throw new Error('You can save up to 20 templates. Delete an unused template first.');
      const replaced = templates.some(old => old.name === item.name);
      persistTemplates([...templates.filter(old => old.name !== item.name), item], item.name);
      templateMessage(
        replaced ? `Updated “${item.name}”. The template with this name was replaced.` : `Saved “${item.name}”.`
      );
    } catch (error) {
      templateMessage(errorMessage(error), true);
    }
  });

  $('#delete-template').addEventListener('click', () => {
    try {
      const name = $('#saved-template').value;
      persistTemplates(templates.filter(item => item.name !== name));
      templateMessage(`Deleted “${name}”.`);
    } catch {
      templateMessage('The browser could not save template changes. Check its storage settings.', true);
    }
  });

  $('#export-templates').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ format: 'stackforge-presets', version: 1, templates }, null, 2)], {
      type: 'application/json'
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'stackforge-presets.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    templateMessage('Templates exported. Keep a backup or import them into another browser.');
  });

  $('#import-templates').addEventListener('click', () => $('#template-file').click());

  $('#template-file').addEventListener('change', async event => {
    try {
      const file = event.target.files[0];
      if (!file) return;
      if (file.size > 65536) throw new Error('Template files must not exceed 64 KB.');
      const incoming = parseTemplateFile(await file.text(), getState().catalog);
      const added = incoming.filter(item => !templates.some(old => old.name === item.name));
      if (templates.length + added.length > 20)
        throw new Error('Importing would exceed 20 templates. Delete unused templates first.');
      persistTemplates([...templates, ...added]);
      templateMessage(
        `Templates imported: ${added.length}. Duplicate names skipped: ${incoming.length - added.length}.`
      );
    } catch (error) {
      templateMessage(errorMessage(error), true);
    } finally {
      event.target.value = '';
    }
  });

  return { loadStoredTemplates, refreshTemplates };
}
