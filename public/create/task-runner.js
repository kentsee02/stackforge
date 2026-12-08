import { errorMessage, post, request } from '/api.js';
import { setText } from '/i18n.js';

const statusNames = {
  running: 'Running',
  cancelling: 'Stopping',
  cancelled: 'Cancelled',
  failed: 'Incomplete',
  complete: 'Completed'
};

export function createTaskRunner({
  $,
  activity,
  getState,
  isRunning,
  lockForm,
  restoreOptions,
  renderEnvironment
}) {
  let currentJob;
  let pollTimer;
  let currentOptions;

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
    if (isRunning()) return;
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
      const state = getState();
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
        if (!isRunning()) lockForm(true);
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
        for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (
          document.querySelectorAll('[data-open]')
        ))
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

  function startTrackedJob(id, options) {
    currentJob = id;
    currentOptions = options;
    revealTask();
    $('#cancel-job').hidden = false;
    $('#cancel-job').disabled = false;
    try {
      sessionStorage.setItem('stackforge.job', JSON.stringify({ id: currentJob, options }));
    } catch {}
    clearTimeout(pollTimer);
    pollJob();
  }

  function setOptionsDraft(options) {
    currentOptions = options;
  }

  async function restoreSession() {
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
  }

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
      showError(errorMessage(error));
    }
  });

  $('#cancel-job').addEventListener('click', async () => {
    $('#cancel-job').disabled = true;
    try {
      await post(`/api/jobs/${currentJob}/cancel`, {}, null);
      clearTimeout(pollTimer);
      pollJob();
    } catch (error) {
      setText($('#job-message'), errorMessage(error));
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
      showError(errorMessage(error));
      $('#resume-job').hidden = false;
    }
  });

  $('#job-history').addEventListener('change', async () => {
    if (isRunning() || !$('#job-history').value) return;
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

  for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('[data-open]')))
    button.addEventListener('click', async () => {
      const id = currentJob,
        action = button.dataset.open;
      if (!id || isRunning()) return;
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
          setText($('#open-message'), errorMessage(error));
          $('#open-message').dataset.status = 'error';
        }
      } finally {
        if (currentJob === id) button.disabled = !getState().desktop?.[action];
      }
    });

  return {
    renderHistory,
    showError,
    resetActivity,
    startTrackedJob,
    setOptionsDraft,
    openHistoryJob,
    restoreSession
  };
}
