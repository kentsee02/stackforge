import { errorMessage, post, request } from '/api.js';
import { setText, setupI18n } from '/i18n.js';
setupI18n();
import { aiElement, localAi } from '/local-ai.js';
import { createPreviewController } from './preview.js';
import { createTaskRunner } from './task-runner.js';
import { createTemplatesController } from './templates.js';

const $ = selector => document.querySelector(selector);
const form = $('#project-form');
const createButton = $('#create');
const activity = $('#activity');
let state;
let running = false;
let repoNameEdited = false;
let pickingDirectory = false;
let directoryWrites = Promise.resolve();

function readOptions() {
  const values = new FormData(form);
  return {
    name: String(values.get('name') ?? '').trim(),
    parentDir: String(values.get('parentDir') ?? '').trim(),
    groupId: $('#group-id').value || 'com.example',
    frontend: values.get('frontend'),
    backend: values.get('backend'),
    database: values.get('database'),
    install: $('#install').checked,
    git: $('#git').checked,
    commit: $('#commit').checked,
    publish: $('#publish').checked,
    authorName: $('#author-name').value.trim(),
    authorEmail: $('#author-email').value.trim(),
    repoName: $('#repo-name').value.trim() || String(values.get('name') ?? '').trim(),
    visibility: $('#visibility').value,
    ...(values.get('database') === 'sqlserver' && { acceptSqlServerTerms: $('#accept-sqlserver-terms').checked }),
    ...($('#task-list-starter').checked && { starter: 'task-list' })
  };
}

function syncGit(source) {
  if (source === 'publish' && $('#publish').checked) {
    $('#git').checked = true;
    $('#commit').checked = true;
  }
  if (source === 'commit' && $('#commit').checked) $('#git').checked = true;
  if (!$('#git').checked) {
    $('#commit').checked = false;
    $('#publish').checked = false;
  }
  if (!$('#commit').checked) $('#publish').checked = false;
}

const preview = createPreviewController({
  $,
  form,
  createButton,
  readOptions,
  getState: () => state,
  isRunning: () => running,
  onPreset(values) {
    tasks.resetActivity();
    ['frontend', 'backend', 'database'].forEach((key, i) => {
      form.elements[key].value = values[i];
    });
    $('#task-list-starter').checked = false;
    $('#publish').checked = false;
    preview.updatePreview();
    preview.scheduleChecks();
  }
});

let templates;

function lockForm(value) {
  running = value;
  if (value) stackAi.reset();
  document.body.classList.toggle('is-running', value);
  preview.cancelPendingChecks();
  for (const input of form.querySelectorAll('input, select, textarea, button')) input.disabled = value;
  stackAi.setDisabled(value);
  for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (
    document.querySelectorAll('[data-preset], #check-environment, #retry-publish, #resume-job, #job-history')
  ))
    button.disabled = value;
  createButton.disabled = value || pickingDirectory;
  $('#browse-directory').disabled = value || pickingDirectory || !state.desktop?.picker;
  setText(createButton.querySelector('span'), value ? 'Creating…' : 'Create project');
  if (!value) {
    preview.updatePreview();
    templates.refreshTemplates($('#saved-template').value);
  }
}

function restoreOptions(options) {
  preview.resetEnvironmentSummary();
  for (const key of ['frontend', 'backend', 'database', 'name', 'parentDir', 'groupId'])
    if (options[key]) form.elements[key].value = options[key];
  $('#accept-sqlserver-terms').checked = options.acceptSqlServerTerms === true;
  $('#task-list-starter').checked = options.starter === 'task-list';
  for (const key of ['install', 'git', 'commit', 'publish']) $(`#${key}`).checked = Boolean(options[key]);
  for (const [id, key] of [
    ['author-name', 'authorName'],
    ['author-email', 'authorEmail'],
    ['repo-name', 'repoName'],
    ['visibility', 'visibility']
  ])
    $(`#${id}`).value = options[key] || (key === 'visibility' ? 'private' : '');
  preview.updatePreview();
}

const tasks = createTaskRunner({
  $,
  activity,
  getState: () => state,
  isRunning: () => running,
  lockForm,
  restoreOptions,
  renderEnvironment: preview.renderEnvironment
});

templates = createTemplatesController({
  $,
  readOptions,
  getState: () => state,
  isRunning: () => running,
  onApplyTemplate(config) {
    tasks.resetActivity();
    for (const key of ['frontend', 'backend', 'database']) form.elements[key].value = config[key];
    $('#task-list-starter').checked = config.starter === 'task-list';
    $('#group-id').value = config.groupId;
    for (const key of ['install', 'git', 'commit']) $(`#${key}`).checked = config[key];
    $('#publish').checked = false;
    syncGit();
    preview.updatePreview();
    preview.scheduleChecks();
  }
});

const stackAi = localAi(
  $('#stack-ai'),
  'stack',
  () => {
    const brief = $('#stack-ai-brief').value.trim();
    return brief && state && !running && { brief };
  },
  (result, { suggestions }) => {
    for (const choice of suggestions) {
      const row = aiElement('section', undefined, 'ai-suggestion');
      const keys = ['frontend', 'backend', 'database'];
      const labels = keys.map(key => state.catalog[key].find(item => item.id === choice[key])?.name);
      const headline = aiElement('h4');
      setText(headline, labels);
      const reason = aiElement('p');
      reason.textContent = choice.reason;
      const requirements = aiElement('p', undefined, 'hint');
      setText(requirements, choice.requirements);
      const apply = aiElement('button', 'Use this stack', 'secondary');
      apply.type = 'button';
      apply.addEventListener('click', () => {
        if (running) return;
        tasks.resetActivity();
        for (const key of keys) form.elements[key].value = choice[key];
        $('#task-list-starter').checked = false;
        $('#accept-sqlserver-terms').checked = false;
        $('#publish').checked = false;
        syncGit();
        preview.updatePreview();
        preview.scheduleChecks();
        $('#project-name').focus();
      });
      row.append(headline, reason, requirements, apply);
      result.append(row);
    }
  }
);

form.addEventListener('input', event => {
  if (running || ['template-name', 'template-file', 'remember-directory'].includes(event.target.id)) return;
  tasks.resetActivity();
  if (event.target.id === 'repo-name') repoNameEdited = true;
  if (event.target.id === 'project-name' && !repoNameEdited) $('#repo-name').value = event.target.value;
  if (event.target.id === 'task-list-starter' && event.target.checked) {
    const starter = state.catalog.starter?.find(item => item.id === 'task-list');
    for (const [key, value] of Object.entries(starter?.stack ?? {})) form.elements[key].value = value;
  }
  syncGit(event.target.id);
  preview.updatePreview();
  preview.scheduleChecks();
});
form.addEventListener('change', event => {
  if (event.target.id === 'remember-directory') {
    saveDirectory();
    return;
  }
  if (running || ['saved-template', 'template-file'].includes(event.target.id)) return;
  tasks.resetActivity();
  syncGit(event.target.id);
  preview.updatePreview();
  preview.scheduleChecks();
  if (event.target.id === 'parent-dir' && $('#remember-directory').checked) saveDirectory();
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (running || pickingDirectory || !state || !form.reportValidity()) return;
  const options = readOptions();
  tasks.setOptionsDraft(options);
  if (options.frontend === 'none' && options.backend === 'none') {
    tasks.showError('Choose at least one frontend or backend.');
    return;
  }
  $('#result').hidden = true;
  setText($('#open-message'), '');
  $('#recovery').hidden = true;
  $('#resume-job').hidden = true;
  setText($('#logs'), '');
  $('#logs-panel').hidden = false;
  $('#logs-panel').open = false;
  $('#progress').hidden = false;
  $('#progress').value = 0;
  activity.dataset.status = 'running';
  setText($('#job-state'), 'Preparing');
  setText($('#job-message'), 'Running preflight checks…');
  lockForm(true);
  try {
    const data = await post('/api/projects', options, null).catch(error => {
      if (error.data?.environment) preview.renderEnvironment(error.data.environment);
      throw error;
    });
    if ($('#remember-directory').checked && state.preferences.directory !== options.parentDir) saveDirectory();
    tasks.startTrackedJob(data.id, options);
  } catch (error) {
    tasks.showError(errorMessage(error));
  }
});

form.addEventListener(
  'invalid',
  event => {
    const details = event.target.closest('details');
    if (details) details.open = true;
  },
  true
);
document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !running && !createButton.disabled) {
    event.preventDefault();
    form.requestSubmit(createButton);
  }
});

function renderRecentDirectories(preferences) {
  state.preferences = preferences;
  $('#recent-directories').replaceChildren(
    ...preferences.recentDirectories.map(path => {
      const option = document.createElement('option');
      option.value = path;
      return option;
    })
  );
}

function directoryMessage(message, error = false) {
  setText($('#directory-message'), message);
  $('#directory-message').dataset.status = error ? 'error' : 'ok';
}

function saveDirectory() {
  const preferences = {
    rememberDirectory: $('#remember-directory').checked,
    directory: $('#parent-dir').value.trim()
  };
  const writing = directoryWrites
    .catch(() => {})
    .then(async () => {
      try {
        const data = await post('/api/preferences', preferences, null);
        renderRecentDirectories(data);
        directoryMessage(
          data.rememberDirectory
            ? 'Location saved on this computer.'
            : 'Location history cleared. This choice will not be remembered.'
        );
      } catch (error) {
        directoryMessage({ code: 'LOCATION_SAVE_FAILED', params: { error: errorMessage(error) } }, true);
      }
    });
  directoryWrites = writing;
  return writing;
}

$('#default-directory').addEventListener('click', async () => {
  if (!state || running || pickingDirectory) return;
  $('#parent-dir').value = state.defaultDir;
  tasks.resetActivity();
  preview.updatePreview();
  preview.scheduleChecks();
  if ($('#remember-directory').checked) await saveDirectory();
  else directoryMessage('Default location restored.');
});

$('#browse-directory').addEventListener('click', async () => {
  if (!state?.desktop?.picker || running || pickingDirectory) return;
  pickingDirectory = true;
  for (const id of [
    'browse-directory',
    'remember-directory',
    'default-directory',
    'create',
    'job-history',
    'retry-publish',
    'resume-job'
  ])
    $('#' + id).disabled = true;
  $('#parent-dir').readOnly = true;
  setText($('#browse-directory'), 'Choosing…');
  directoryMessage('Choose a folder in the system dialog.');
  try {
    const data = await post(
      '/api/desktop/pick-directory',
      {
        initialDir: $('#parent-dir').value.trim(),
        language: document.documentElement.lang
      },
      null
    );
    if (data.path) {
      $('#parent-dir').value = data.path;
      tasks.resetActivity();
      preview.updatePreview();
      preview.scheduleChecks();
      if ($('#remember-directory').checked) await saveDirectory();
      else directoryMessage('Folder selected.');
    } else directoryMessage('Folder selection cancelled.');
  } catch (error) {
    directoryMessage(errorMessage(error), true);
  } finally {
    pickingDirectory = false;
    $('#parent-dir').readOnly = false;
    for (const id of [
      'remember-directory',
      'default-directory',
      'create',
      'job-history',
      'retry-publish',
      'resume-job'
    ])
      $('#' + id).disabled = running;
    $('#browse-directory').disabled = running || !state.desktop?.picker;
    setText($('#browse-directory'), 'Browse…');
  }
});

async function init() {
  try {
    state = await request('/api/state', {
      timeout: null,
      fallback: 'Cannot connect to the local service. Refresh the page.'
    });
    tasks.renderHistory(state.jobs || []);
    ['frontend', 'backend', 'database'].forEach(preview.choices);
    const preferencesDirectory = state.preferences || { rememberDirectory: true, recentDirectories: [] };
    $('#remember-directory').checked = preferencesDirectory.rememberDirectory;
    $('#parent-dir').value =
      (preferencesDirectory.rememberDirectory && preferencesDirectory.directory) || state.defaultDir;
    renderRecentDirectories(preferencesDirectory);
    $('#parent-dir').readOnly = false;
    $('#remember-directory').disabled = false;
    $('#default-directory').disabled = false;
    $('#browse-directory').disabled = !state.desktop?.picker;
    if (!state.desktop?.picker)
      directoryMessage('No system folder picker is available. Enter an absolute path manually.');
    setText($('#node-version'), `Node.js ${state.node} · Connected`);
    let preferences;
    try {
      preferences = JSON.parse(localStorage.getItem('stackforge.preferences') || 'null');
    } catch {}
    if (preferences) {
      for (const key of ['frontend', 'backend', 'database'])
        if (state.catalog[key].some(item => item.id === preferences[key]))
          form.elements[key].value = preferences[key];
      $('#task-list-starter').checked = preferences.starter === 'task-list';
      for (const key of ['install', 'git', 'commit'])
        if (typeof preferences[key] === 'boolean') $(`#${key}`).checked = preferences[key];
      if (typeof preferences.groupId === 'string') $('#group-id').value = preferences.groupId;
    }
    templates.loadStoredTemplates();
    createButton.disabled = false;
    syncGit();
    preview.updatePreview();
    preview.scheduleChecks();
    const requestedJob = new URLSearchParams(window.location.search).get('job');
    if (/^[a-f0-9-]{36}$/.test(requestedJob ?? '')) {
      if (await tasks.openHistoryJob(requestedJob)) return;
      setText($('#job-message'), 'Could not load the selected creation task.');
    }
    await tasks.restoreSession();
  } catch (error) {
    setText($('#job-state'), 'Service disconnected');
    setText($('#job-message'), errorMessage(error));
  }
}
init();
