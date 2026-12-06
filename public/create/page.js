import { request, post } from '/api.js';
import { setText, setupI18n } from '/i18n.js';
setupI18n();
import { normalizeTemplate, parseTemplateFile } from './template-store.js';
import { aiElement, localAi } from '/local-ai.js';

const $ = selector => document.querySelector(selector);
const form = $('#project-form');
const createButton = $('#create');
const activity = $('#activity');
let state;
let running = false;
let currentJob;
let pollTimer;
let currentOptions;
let checkTimer;
let checkSerial = 0;
let repoNameEdited = false;
let templates = [];
let pickingDirectory = false;
let directoryWrites = Promise.resolve();
const statusNames = {
  running: 'Running',
  cancelling: 'Stopping',
  cancelled: 'Cancelled',
  failed: 'Incomplete',
  complete: 'Completed'
};
const presets = {
  java: ['vue', 'spring', 'mysql'],
  node: ['react', 'express', 'postgres'],
  nest: ['react', 'nestjs', 'postgres'],
  web: ['vue', 'none', 'none']
};
const choiceIcons = {
  vue: '<path d="M3 5h4l5 8 5-8h4L12 21zM7 5h3l2 3 2-3h3"/>',
  react:
    '<circle cx="12" cy="12" r="2"/><ellipse cx="12" cy="12" rx="10" ry="4"/><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(120 12 12)"/>',
  spring: '<path d="M20 3c2 10-3 18-10 17C3 19 2 12 7 8c4-3 8-1 13-5ZM5 21l12-12"/>',
  express: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5M14 4l-4 16"/>',
  nestjs: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5M12 12v9"/>',
  fastapi: '<circle cx="12" cy="12" r="9"/><path d="m13 5-5 8h4l-1 6 5-8h-4z"/>',
  aspnet: '<path d="M3 8h18M3 16h18M9 3l-2 18M17 3l-2 18"/>',
  mysql: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  postgres: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  sqlite: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6"/>',
  sqlserver: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  none: '<path d="M5 5l14 14M19 5 5 19"/>'
};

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

function choices(key) {
  const container = $(`#${key}-options`);
  for (const [index, item] of state.catalog[key].entries()) {
    const label = document.createElement('label');
    label.className = 'choice';
    const input = document.createElement('input');
    Object.assign(input, { type: 'radio', name: key, value: item.id, checked: index === 0 });
    const text = document.createElement('span');
    const title = document.createElement('strong');
    setText(title, item.name);
    const detail = document.createElement('small');
    setText(detail, item.detail);
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = choiceIcons[item.id]; // Authored, fixed SVG; never user input.
    text.append(title, detail);
    label.append(icon, text, input);
    container.append(label);
  }
}

function updatePreview() {
  if (!state) return;
  const backend = form.elements.backend.value;
  const supported = state.catalog.backend.find(choice => choice.id === backend).databases;
  for (const input of /** @type {NodeListOf<HTMLInputElement>} */ (
    document.querySelectorAll('input[name=database]')
  ))
    input.disabled = !supported.includes(input.value);
  if (!supported.includes(form.elements.database.value)) form.elements.database.value = 'none';
  const taskList = state.catalog.starter?.find(item => item.id === 'task-list');
  $('#starter-options').hidden = !taskList;
  if (!taskList || Object.entries(taskList.stack).some(([key, value]) => form.elements[key].value !== value))
    $('#task-list-starter').checked = false;
  $('#group-field').hidden = backend !== 'spring';
  $('#group-id').disabled = backend !== 'spring';
  $('#identity-fields').hidden = !$('#commit').checked;
  $('#publish-fields').hidden = !$('#publish').checked;
  for (const field of /** @type {NodeListOf<HTMLInputElement>} */ (
    document.querySelectorAll('#identity-fields input')
  ))
    field.disabled = !$('#commit').checked;
  for (const field of /** @type {NodeListOf<HTMLInputElement | HTMLSelectElement>} */ (
    document.querySelectorAll('#publish-fields input, #publish-fields select')
  ))
    field.disabled = !$('#publish').checked;
  const options = readOptions();
  const database = state.catalog.database.find(item => item.id === options.database);
  const containerDatabase = database?.port;
  const terms = $('#accept-sqlserver-terms');
  $('#sqlserver-terms').hidden = !database?.terms;
  terms.disabled = running || !database?.terms;
  if (database?.terms) $('#sqlserver-terms-link').href = database.terms;
  else terms.checked = false;
  if (options.commit || options.publish) $('#git-details').open = true;
  for (const button of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-preset]'))) {
    button.setAttribute(
      'aria-pressed',
      String(
        ['frontend', 'backend', 'database'].every(
          (key, index) => options[key] === presets[button.dataset.preset][index]
        )
      )
    );
  }
  const separator = options.parentDir.includes('\\') ? '\\' : '/';
  $('#destination-preview').textContent =
    options.parentDir.replace(/[\\/]+$/, '') + separator + (options.name || 'my-project');
  if (!running)
    setText(
      createButton.querySelector('span'),
      options.publish ? 'Create and publish to GitHub' : 'Check and create project'
    );
  setText(
    $('#publish-notice'),
    options.visibility === 'public'
      ? 'Push code to a new public repository under your current GitHub account. Source code and commit history will be visible to everyone.'
      : 'Push code to a new private repository under your current GitHub account.'
  );
  const labels = ['frontend', 'backend', 'database']
    .filter(key => options[key] !== 'none')
    .map(key => state.catalog[key].find(item => item.id === options[key]).name);
  setText($('#stack-label'), labels.join(' / '));
  $('#tree-name').textContent = options.name || 'my-project';
  const nodes = /** @type {[string, string[]?][]} */ ([]);
  if (options.frontend !== 'none')
    nodes.push([
      'frontend/',
      [
        `src/App.${options.frontend === 'vue' ? 'vue' : 'tsx'}`,
        `src/main.${options.frontend === 'vue' ? 'ts' : 'tsx'}`,
        'vite.config.ts',
        'package.json'
      ]
    ]);
  if (backend === 'spring')
    nodes.push(['backend/', ['src/main/java/', 'src/main/resources/', 'pom.xml', 'mvnw · mvnw.cmd']]);
  if (backend === 'express')
    nodes.push(['backend/', ['src/server.ts', ...(options.starter ? ['src/tasks.ts'] : []), 'package.json']]);
  if (backend === 'nestjs')
    nodes.push([
      'backend/',
      [
        'src/main.ts',
        'src/app.module.ts',
        'src/health.controller.ts',
        ...(options.database !== 'none' ? ['src/database.service.ts'] : []),
        'nest-cli.json',
        'tsconfig.json',
        'package.json'
      ]
    ]);
  if (backend === 'fastapi')
    nodes.push([
      'backend/',
      [
        'app/main.py',
        ...(options.database !== 'none' ? ['app/database.py'] : []),
        'tests/test_health.py',
        'pyproject.toml',
        ...(options.install ? ['uv.lock'] : [])
      ]
    ]);
  if (backend === 'aspnet')
    nodes.push([
      'backend/',
      [
        'Api/Program.cs',
        ...(options.database !== 'none' ? ['Api/ProjectDatabase.cs'] : []),
        ...(options.database === 'sqlite' ? ['Api/appsettings.json'] : []),
        'Tests/HealthTests.cs',
        'StackForge.slnx',
        'global.json'
      ]
    ]);
  if (containerDatabase) nodes.push(['compose.yaml'], ['.env · .env.example']);
  nodes.push(['scripts/dev.mjs'], ['package.json'], ['README.md'], ['stackforge.json']);
  if (options.git) nodes.push(['.git/']);
  $('#file-tree').textContent = nodes
    .map(
      ([name, children], index) =>
        `${index === nodes.length - 1 ? '└' : '├'}─ ${name}${children ? '\n' + children.map((child, ci) => `${index === nodes.length - 1 ? ' ' : '│'}  ${ci === children.length - 1 ? '└' : '├'}─ ${child}`).join('\n') : ''}`
    )
    .join('\n');
  const backendSetup =
    backend === 'fastapi'
      ? 'uv --directory backend sync'
      : backend === 'aspnet'
        ? 'dotnet restore backend/StackForge.slnx'
        : undefined;
  const setup = backendSetup
    ? [...(options.frontend !== 'none' ? ['npm install'] : []), backendSetup]
    : ['npm install'];
  $('#start-command').textContent = [...(!options.install ? setup : []), 'npm run dev'].join('\n');
  setText(
    $('#launch-description'),
    containerDatabase
      ? 'Start the database, frontend, and backend together. Database data is stored in a Docker volume.'
      : backend === 'none'
        ? 'Start the Vite development server and begin building your app.'
        : options.frontend === 'none'
          ? 'Start the backend with a ready-to-use health endpoint.'
          : 'Start the frontend and backend together. Requests to /api are proxied to the local backend.'
  );
  setText(
    $('#database-hint'),
    options.database === 'sqlite'
      ? 'The first start creates the SQLite file at backend/data/app.sqlite.'
      : containerDatabase
        ? 'Includes Compose and a database driver. The database starts with your development server.'
        : 'No database service. You can add one later.'
  );
  const requirements = ['Node.js 22.12+'];
  if (backend === 'spring') requirements.push('Java 21+ · Maven Wrapper included');
  if (backend === 'fastapi') requirements.push('Python 3.12 · uv 0.10.8+');
  if (backend === 'aspnet') requirements.push('.NET 10 SDK');
  if (containerDatabase) requirements.push('Docker Desktop / Docker Compose v2');
  if (options.git) requirements.push('Git');
  $('#requirements').replaceChildren(
    ...requirements.map(text => {
      const li = document.createElement('li');
      setText(li, text);
      return li;
    })
  );
  try {
    localStorage.setItem(
      'stackforge.preferences',
      JSON.stringify({
        frontend: options.frontend,
        backend,
        database: options.database,
        starter: options.starter,
        groupId: options.groupId,
        install: options.install,
        git: options.git,
        commit: options.commit
      })
    );
  } catch {}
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

function renderEnvironment(report) {
  const errors = report.checks.filter(item => item.status === 'error');
  const warnings = report.checks.filter(item => item.status === 'warning');
  const passed = report.checks.filter(item => item.status === 'ok');
  $('.environment').dataset.status = errors.length ? 'error' : warnings.length ? 'warning' : 'ok';
  setText(
    $('#environment-summary'),
    errors.length
      ? `Resolve these issues before creating: ${errors.length}`
      : warnings.length
        ? `Ready to create · Startup warnings: ${warnings.length}`
        : 'Environment ready to create'
  );
  const row = item => {
    const li = document.createElement('li');
    li.dataset.status = item.status;
    const title = document.createElement('strong');
    setText(title, item.label);
    const detail = document.createElement('p');
    setText(detail, item.detail);
    li.append(title, detail);
    if (item.status !== 'ok' && item.fix) {
      const fix = document.createElement('p');
      setText(fix, item.fix);
      li.append(fix);
    }
    if (item.url) {
      const link = document.createElement('a');
      link.href = item.url;
      setText(link, 'Open official installation guide');
      link.target = '_blank';
      link.rel = 'noreferrer';
      li.append(link);
    }
    return li;
  };
  $('#critical-checks').replaceChildren(...[...errors, ...warnings].map(row));
  $('#passed-checks').replaceChildren(...passed.map(row));
  setText($('#all-checks summary'), `Passed checks: ${passed.length}`);
}

async function runChecks() {
  if (!state || running) return;
  const serial = ++checkSerial;
  $('#check-environment').disabled = true;
  setText($('#environment-summary'), 'Checking requirements for this configuration…');
  try {
    const report = await post('/api/checks', readOptions(), 40_000);
    if (serial !== checkSerial) return;
    renderEnvironment(report);
  } catch (error) {
    if (serial !== checkSerial) return;
    $('.environment').dataset.status = 'error';
    setText(
      $('#environment-summary'),
      error.message || 'Checks did not finish. Check the local service and try again.'
    );
  } finally {
    if (serial === checkSerial) $('#check-environment').disabled = running;
  }
}

function scheduleChecks() {
  clearTimeout(checkTimer);
  ++checkSerial; // ignore a response for an older configuration immediately
  $('.environment').dataset.status = 'checking';
  setText($('#environment-summary'), 'Checking requirements for this configuration…');
  $('#critical-checks').replaceChildren();
  $('#passed-checks').replaceChildren();
  setText($('#all-checks summary'), 'Checking…');
  checkTimer = setTimeout(runChecks, 650);
}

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
  $('#delete-template').disabled = running || !select.value;
  $('#export-templates').disabled = running || !templates.length;
}

function persistTemplates(next, selected = '') {
  localStorage.setItem(
    'stackforge.templates',
    JSON.stringify({ format: 'stackforge-presets', version: 1, templates: next })
  );
  templates = next;
  refreshTemplates(selected);
}

function applyTemplate(config) {
  resetActivity();
  for (const key of ['frontend', 'backend', 'database']) form.elements[key].value = config[key];
  $('#task-list-starter').checked = config.starter === 'task-list';
  $('#group-id').value = config.groupId;
  for (const key of ['install', 'git', 'commit']) $(`#${key}`).checked = config[key];
  $('#publish').checked = false;
  syncGit();
  updatePreview();
  scheduleChecks();
}

function lockForm(value) {
  running = value;
  if (value) stackAi.reset();
  document.body.classList.toggle('is-running', value);
  clearTimeout(checkTimer);
  ++checkSerial;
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
    updatePreview();
    refreshTemplates($('#saved-template').value);
  }
}

function restoreOptions(options) {
  clearTimeout(checkTimer);
  ++checkSerial;
  $('.environment').dataset.status = 'idle';
  setText(
    $('#environment-summary'),
    'Task configuration restored. Requirements will be checked before creating a new project.'
  );
  $('#critical-checks').replaceChildren();
  $('#passed-checks').replaceChildren();
  setText($('#all-checks summary'), 'Not checked again yet');
  $('#check-environment').disabled = running;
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
  updatePreview();
}

function renderHistory(jobs) {
  $('#history-field').hidden = !jobs.length;
  const empty = document.createElement('option');
  empty.value = '';
  setText(empty, 'Choose a saved task');
  $('#job-history').replaceChildren(
    empty,
    ...jobs.map(job => {
      const option = document.createElement('option');
      option.value = job.id;
      setText(option, `${job.name} · ${statusNames[job.status] || job.status}`);
      return option;
    })
  );
  if (jobs.some(job => job.id === currentJob)) $('#job-history').value = currentJob;
}

async function refreshHistory() {
  try {
    renderHistory(await request('/api/jobs', { timeout: null }));
  } catch {}
}

function showError(message) {
  activity.dataset.status = 'failed';
  setText($('#job-state'), 'Creation failed');
  setText($('#job-message'), message);
  $('#progress').hidden = true;
  lockForm(false);
}

function resetActivity() {
  if (running) return;
  clearTimeout(pollTimer);
  currentJob = undefined;
  currentOptions = undefined;
  activity.dataset.status = 'idle';
  document.body.classList.remove('has-task');
  setText($('#job-state'), 'Ready');
  setText($('#job-message'), 'Your project will be created in a new folder.');
  for (const id of ['result', 'recovery', 'resume-job', 'cancel-job', 'logs-panel', 'progress'])
    $(`#${id}`).hidden = true;
  $('#job-history').value = '';
  setText($('#open-message'), '');
}

function revealTask() {
  document.body.classList.add('has-task');
  if (window.matchMedia('(max-width: 800px)').matches)
    activity.scrollIntoView({ block: 'start', behavior: 'instant' });
}

async function pollJob() {
  const polledJob = currentJob;
  try {
    const job = await request(`/api/jobs/${polledJob}`, { timeout: null });
    if (currentJob !== polledJob) return;
    activity.dataset.status = job.status;
    document.body.classList.add('has-task');
    setText(
      $('#job-state'),
      job.status === 'running'
        ? `${job.progress}%`
        : job.status === 'complete'
          ? 'Project created'
          : statusNames[job.status] || 'Creation failed'
    );
    setText($('#job-message'), job.status === 'failed' ? job.error : job.step);
    $('#progress').value = job.progress;
    setText($('#logs'), job.logs.join('\n'));
    const active = ['running', 'cancelling'].includes(job.status);
    $('#cancel-job').hidden = !active;
    $('#cancel-job').disabled = job.status === 'cancelling';
    setText($('#cancel-job'), job.status === 'cancelling' ? 'Stopping…' : 'Cancel task');
    $('#resume-job').hidden = !job.canResume;
    $('#recovery').hidden = !job.canResume;
    if (job.canResume) {
      setText(
        $('#checkpoint-summary'),
        job.retainedPath
          ? `Completed steps retained: ${job.completed.length}. Project files are preserved.`
          : 'Preflight checks have not passed. Fix the environment and retry.'
      );
      setText($('#retained-path'), job.retainedPath || '');
    }
    if (job.environment) renderEnvironment(job.environment);
    if (active) {
      if (!running) lockForm(true);
      pollTimer = setTimeout(pollJob, 900);
      return;
    }
    $('#progress').hidden = true;
    lockForm(false);
    try {
      sessionStorage.removeItem('stackforge.job');
    } catch {}
    $('#result').hidden = !job.result;
    if (job.result) {
      $('#result').hidden = false;
      $('#result-path').textContent = job.result.path;
      $('#result-commands').textContent = job.result.commands.join('\n');
      $('#open-actions').hidden = job.status !== 'complete';
      for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('[data-open]')))
        button.disabled = job.status !== 'complete' || !state.desktop?.[button.dataset.open];
      setText(
        $('#open-help'),
        ['folder', 'vscode', 'terminal'].every(action => state.desktop?.[action])
          ? ''
          : 'Some desktop apps were not found. You can copy the project path instead.'
      );
      if (job.status === 'complete')
        setText($('#job-message'), 'Files are ready. Open the project directory to start developing.');
      const remote = job.result.remote;
      $('#remote-link').hidden = remote?.status !== 'published';
      $('#retry-publish').hidden = remote?.status !== 'failed';
      setText(
        $('#remote-result'),
        remote?.status === 'published'
          ? remote.visibility === 'public'
            ? 'Published to GitHub · Public repository'
            : 'Published to GitHub · Private repository'
          : remote?.status === 'failed'
            ? `Local project preserved. GitHub publishing failed: ${remote.error}`
            : ''
      );
      if (remote?.status === 'published') $('#remote-link').href = remote.url;
      if (remote?.status === 'failed') {
        setText($('#job-state'), 'Created locally');
        $('#logs-panel').open = true;
      }
    }
    if (job.status !== 'complete') $('#logs-panel').open = true;
    refreshHistory();
  } catch (error) {
    if (currentJob !== polledJob) return;
    if (error.status === 404) {
      try {
        sessionStorage.removeItem('stackforge.job');
      } catch {}
      showError('This task is no longer available. Check the destination directory before creating again.');
      return;
    }
    setText($('#job-state'), 'Disconnected');
    setText(
      $('#job-message'),
      'Cannot read task status. Check the local service. Progress will resume when the connection returns.'
    );
    pollTimer = setTimeout(pollJob, 3000);
  }
}

form.addEventListener('input', event => {
  if (running || ['template-name', 'template-file', 'remember-directory'].includes(event.target.id)) return;
  resetActivity();
  if (event.target.id === 'repo-name') repoNameEdited = true;
  if (event.target.id === 'project-name' && !repoNameEdited) $('#repo-name').value = event.target.value;
  if (event.target.id === 'task-list-starter' && event.target.checked) {
    const starter = state.catalog.starter?.find(item => item.id === 'task-list');
    for (const [key, value] of Object.entries(starter?.stack ?? {})) form.elements[key].value = value;
  }
  syncGit(event.target.id);
  updatePreview();
  scheduleChecks();
});
form.addEventListener('change', event => {
  if (event.target.id === 'remember-directory') {
    saveDirectory();
    return;
  }
  if (running || ['saved-template', 'template-file'].includes(event.target.id)) return;
  resetActivity();
  syncGit(event.target.id);
  updatePreview();
  scheduleChecks();
  if (event.target.id === 'parent-dir' && $('#remember-directory').checked) saveDirectory();
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (running || pickingDirectory || !state || !form.reportValidity()) return;
  const options = readOptions();
  currentOptions = options;
  if (options.frontend === 'none' && options.backend === 'none') {
    showError('Choose at least one frontend or backend.');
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
      if (error.data?.environment) renderEnvironment(error.data.environment);
      throw error;
    });
    if ($('#remember-directory').checked && state.preferences.directory !== options.parentDir) saveDirectory();
    currentJob = data.id;
    revealTask();
    $('#cancel-job').hidden = false;
    $('#cancel-job').disabled = false;
    try {
      sessionStorage.setItem('stackforge.job', JSON.stringify({ id: currentJob, options }));
    } catch {}
    clearTimeout(pollTimer);
    pollJob();
  } catch (error) {
    showError(error.message);
  }
});

document.addEventListener('click', event => {
  const preset = event.target instanceof Element ? event.target.closest('[data-preset]') : null;
  if (!(preset instanceof HTMLElement) || running || !state) return;
  resetActivity();
  const values = presets[preset.dataset.preset];
  ['frontend', 'backend', 'database'].forEach((key, i) => {
    form.elements[key].value = values[i];
  });
  $('#task-list-starter').checked = false;
  $('#publish').checked = false;
  updatePreview();
  scheduleChecks();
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
        resetActivity();
        for (const key of keys) form.elements[key].value = choice[key];
        $('#task-list-starter').checked = false;
        $('#accept-sqlserver-terms').checked = false;
        $('#publish').checked = false;
        syncGit();
        updatePreview();
        scheduleChecks();
        $('#project-name').focus();
      });
      row.append(headline, reason, requirements, apply);
      result.append(row);
    }
  }
);

$('#check-environment').addEventListener('click', runChecks);
$('#saved-template').addEventListener('change', () => {
  const item = templates.find(item => item.name === $('#saved-template').value);
  $('#delete-template').disabled = !item;
  if (item) {
    applyTemplate(item.config);
    $('#template-name').value = item.name;
    templateMessage(`Applied “${item.name}”. GitHub publishing is off.`);
  }
});
$('#save-template').addEventListener('click', () => {
  try {
    const item = normalizeTemplate({ name: $('#template-name').value, config: readOptions() }, state.catalog);
    if (templates.length >= 20 && !templates.some(old => old.name === item.name))
      throw new Error('You can save up to 20 templates. Delete an unused template first.');
    const replaced = templates.some(old => old.name === item.name);
    persistTemplates([...templates.filter(old => old.name !== item.name), item], item.name);
    templateMessage(
      replaced ? `Updated “${item.name}”. The template with this name was replaced.` : `Saved “${item.name}”.`
    );
  } catch (error) {
    templateMessage(error.message, true);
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
    const incoming = parseTemplateFile(await file.text(), state.catalog);
    const added = incoming.filter(item => !templates.some(old => old.name === item.name));
    if (templates.length + added.length > 20)
      throw new Error('Importing would exceed 20 templates. Delete unused templates first.');
    persistTemplates([...templates, ...added]);
    templateMessage(
      `Templates imported: ${added.length}. Duplicate names skipped: ${incoming.length - added.length}.`
    );
  } catch (error) {
    templateMessage(error.message, true);
  } finally {
    event.target.value = '';
  }
});
$('#retry-publish').addEventListener('click', async () => {
  lockForm(true);
  $('#progress').hidden = false;
  try {
    await post(`/api/jobs/${currentJob}/publish`, {}, null);
    try {
      sessionStorage.setItem('stackforge.job', JSON.stringify({ id: currentJob, options: currentOptions }));
    } catch {}
    clearTimeout(pollTimer);
    pollJob();
  } catch (error) {
    showError(error.message);
  }
});
$('#cancel-job').addEventListener('click', async () => {
  $('#cancel-job').disabled = true;
  try {
    await post(`/api/jobs/${currentJob}/cancel`, {}, null);
    clearTimeout(pollTimer);
    pollJob();
  } catch (error) {
    setText($('#job-message'), error.message);
    $('#cancel-job').disabled = false;
  }
});
$('#resume-job').addEventListener('click', async () => {
  restoreOptions(currentOptions);
  lockForm(true);
  $('#resume-job').hidden = true;
  $('#progress').hidden = false;
  try {
    await post(`/api/jobs/${currentJob}/retry`, {}, null);
    try {
      sessionStorage.setItem('stackforge.job', JSON.stringify({ id: currentJob, options: currentOptions }));
    } catch {}
    clearTimeout(pollTimer);
    pollJob();
  } catch (error) {
    showError(error.message);
    $('#resume-job').hidden = false;
  }
});
async function openHistoryJob(id) {
  const job = await request('/api/jobs/' + encodeURIComponent(id), { timeout: null }).catch(error => {
    if (!error.status) throw error;
    return undefined;
  });
  if (!job) return false;
  currentJob = job.id;
  currentOptions = job.options;
  setText($('#open-message'), '');
  restoreOptions(job.options);
  clearTimeout(pollTimer);
  if (['running', 'cancelling'].includes(job.status)) lockForm(true);
  $('#logs-panel').hidden = false;
  revealTask();
  pollJob();
  return true;
}
$('#job-history').addEventListener('change', async () => {
  if (running || !$('#job-history').value) return;
  try {
    await openHistoryJob($('#job-history').value);
  } catch {
    setText($('#job-message'), 'Could not load the selected creation task.');
  }
});
$('#copy-path').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#result-path').textContent);
    setText($('#copy-path'), 'Copied');
    setTimeout(() => {
      setText($('#copy-path'), 'Copy path');
    }, 1600);
  } catch {
    setText($('#copy-path'), 'Select and copy the path above');
  }
});

function selectPreviewTab(id) {
  for (const tab of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[role=tab]'))) {
    const selected = tab.id === id;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
  }
}
for (const tab of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[role=tab]'))) {
  tab.addEventListener('click', () => selectPreviewTab(tab.id));
  tab.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const id =
      event.key === 'Home'
        ? 'files-tab'
        : event.key === 'End'
          ? 'start-tab'
          : tab.id === 'files-tab'
            ? 'start-tab'
            : 'files-tab';
    selectPreviewTab(id);
    document.getElementById(id).focus();
  });
}
$('#copy-command').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#start-command').textContent);
    setText($('#copy-command'), 'Copied');
    setTimeout(() => setText($('#copy-command'), 'Copy command'), 1600);
  } catch {
    setText($('#copy-command'), 'Select and copy the command below');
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
        directoryMessage('Unable to save this location: ' + error.message, true);
      }
    });
  directoryWrites = writing;
  return writing;
}
$('#default-directory').addEventListener('click', async () => {
  if (!state || running || pickingDirectory) return;
  $('#parent-dir').value = state.defaultDir;
  resetActivity();
  updatePreview();
  scheduleChecks();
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
      resetActivity();
      updatePreview();
      scheduleChecks();
      if ($('#remember-directory').checked) await saveDirectory();
      else directoryMessage('Folder selected.');
    } else directoryMessage('Folder selection cancelled.');
  } catch (error) {
    directoryMessage(error.message, true);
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
for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('[data-open]')))
  button.addEventListener('click', async () => {
    const id = currentJob,
      action = button.dataset.open;
    if (!id || running) return;
    button.disabled = true;
    $('#open-message').dataset.status = 'ok';
    setText(
      $('#open-message'),
      { folder: 'Opening folder…', vscode: 'Opening VS Code…', terminal: 'Opening terminal…' }[action]
    );
    try {
      await post('/api/jobs/' + id + '/open', { action }, null);
      if (currentJob === id) setText($('#open-message'), 'Open request sent. Check the desktop window.');
    } catch (error) {
      if (currentJob === id) {
        setText($('#open-message'), error.message);
        $('#open-message').dataset.status = 'error';
      }
    } finally {
      if (currentJob === id) button.disabled = !state.desktop?.[action];
    }
  });

async function init() {
  try {
    state = await request('/api/state', {
      timeout: null,
      fallback: 'Cannot connect to the local service. Refresh the page.'
    });
    renderHistory(state.jobs || []);
    ['frontend', 'backend', 'database'].forEach(choices);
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
    try {
      const stored = localStorage.getItem('stackforge.templates');
      if (stored) templates = parseTemplateFile(stored, state.catalog);
    } catch {
      templateMessage('Cannot read saved templates. Import a backup to restore them.', true);
    }
    refreshTemplates();
    createButton.disabled = false;
    syncGit();
    updatePreview();
    scheduleChecks();
    const requestedJob = new URLSearchParams(window.location.search).get('job');
    if (/^[a-f0-9-]{36}$/.test(requestedJob ?? '')) {
      if (await openHistoryJob(requestedJob)) return;
      setText($('#job-message'), 'Could not load the selected creation task.');
    }
    let saved;
    try {
      saved = JSON.parse(sessionStorage.getItem('stackforge.job') || 'null');
    } catch {}
    if (saved?.id && saved.options) {
      // Restore the generating configuration too; disabled fields must match the job.
      restoreOptions(saved.options);
      currentJob = saved.id;
      currentOptions = saved.options;
      const check = await request(`/api/jobs/${currentJob}`, { timeout: null }).catch(error => {
        if (!error.status) throw error;
        return undefined;
      });
      if (check) {
        lockForm(true);
        $('#logs-panel').hidden = false;
        $('#progress').hidden = false;
        pollJob();
      } else {
        try {
          sessionStorage.removeItem('stackforge.job');
        } catch {}
      }
    }
  } catch (error) {
    setText($('#job-state'), 'Service disconnected');
    setText($('#job-message'), error.message);
  }
}
init();
