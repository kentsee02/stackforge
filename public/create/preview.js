import { errorMessage, post } from '/api.js';
import { setText } from '/i18n.js';

export const presets = {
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

export function createPreviewController({ $, form, createButton, readOptions, getState, isRunning, onPreset }) {
  let checkTimer;
  let checkSerial = 0;

  function choices(key) {
    const state = getState();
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
    const state = getState();
    if (!state) return;
    const running = isRunning();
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
    if (!getState() || isRunning()) return;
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
        errorMessage(error) || 'Checks did not finish. Check the local service and try again.'
      );
    } finally {
      if (serial === checkSerial) $('#check-environment').disabled = isRunning();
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

  function cancelPendingChecks() {
    clearTimeout(checkTimer);
    ++checkSerial;
  }

  function resetEnvironmentSummary() {
    cancelPendingChecks();
    $('.environment').dataset.status = 'idle';
    setText(
      $('#environment-summary'),
      'Task configuration restored. Requirements will be checked before creating a new project.'
    );
    $('#critical-checks').replaceChildren();
    $('#passed-checks').replaceChildren();
    setText($('#all-checks summary'), 'Not checked again yet');
    $('#check-environment').disabled = isRunning();
  }

  function selectPreviewTab(id) {
    for (const tab of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[role=tab]'))) {
      const selected = tab.id === id;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
    }
  }

  document.addEventListener('click', event => {
    const preset = event.target instanceof Element ? event.target.closest('[data-preset]') : null;
    if (!(preset instanceof HTMLElement) || isRunning() || !getState()) return;
    onPreset(presets[preset.dataset.preset]);
  });

  $('#check-environment').addEventListener('click', runChecks);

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

  return {
    choices,
    updatePreview,
    renderEnvironment,
    scheduleChecks,
    cancelPendingChecks,
    resetEnvironmentSummary
  };
}
