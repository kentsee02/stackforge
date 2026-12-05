import { setText } from '/i18n.js';

export function createSupportReportPanel({ $, request, post, selectedProject }) {
  const dialog = $('diagnostic-report-dialog');
  const status = $('diagnostic-report-status');
  const preview = $('diagnostic-report-content');
  const download = $('diagnostic-report-download');
  const startupButton = $('startup-diagnostic-report');
  const installButton = $('install-diagnostic-report');
  let active;

  async function open(source) {
    const project = selectedProject();
    if (!project || dialog.open) return;
    active?.controller.abort();
    const controller = new AbortController();
    active = { id: project.id, controller };
    preview.textContent = '';
    preview.hidden = download.disabled = true;
    setText(status, 'Preparing diagnostic report…');
    dialog.showModal();
    try {
      const { token } = await request('/api/state', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
      const { report } = await post('/api/projects/' + encodeURIComponent(project.id) + '/diagnostic-report',
        token, { source }, 30000, controller.signal);
      if (controller.signal.aborted || !dialog.open) return;
      preview.textContent = report;
      preview.hidden = download.disabled = false;
      setText(status, '');
    } catch {
      if (!controller.signal.aborted) setText(status, 'Could not prepare the report. Close this window and try again.');
    }
  }

  startupButton.addEventListener('click', () => open('startup'));
  installButton.addEventListener('click', () => open('install'));
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    active?.controller.abort();
    active = undefined;
    preview.textContent = '';
  });
  download.addEventListener('click', () => {
    if (!dialog.open || download.disabled) return;
    const url = URL.createObjectURL(new Blob([preview.textContent], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'stackforge-diagnostic-report.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  return {
    render(project, actionError) {
      if (dialog.open && active?.id !== project?.id) dialog.close();
      const error = actionError?.id === project?.id ? actionError : undefined;
      startupButton.hidden = project?.status !== 'failed' && error?.action !== 'start';
      installButton.hidden = project?.dependencies?.status !== 'failed' && !error?.action?.startsWith('install');
    }
  };
}
