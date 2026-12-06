import { post } from '/api.js';
import { setText } from '/i18n.js';
import { aiElement, localAi } from '/local-ai.js';
import { createLazyDialog, diagnosticReportDialogMarkup } from '/projects/dialogs.js';

export function createSupportReportPanel({ $, selectedProject, followAction }) {
  const startupButton = $('startup-diagnostic-report');
  const installButton = $('install-diagnostic-report');
  /** @type {{ id: string, controller: AbortController, reviewId?: string } | undefined} */
  let active;
  let status, preview, download, ai;

  const reportDialog = createLazyDialog('diagnostic-report-dialog', diagnosticReportDialogMarkup, dialog => {
    status = $('diagnostic-report-status');
    preview = $('diagnostic-report-content');
    download = $('diagnostic-report-download');
    ai = localAi(
      $('diagnostic-ai'),
      'diagnosis',
      () => active?.reviewId && { reviewId: active.reviewId },
      (result, advice) => {
        const summary = aiElement('p');
        summary.textContent = advice.summary;
        result.append(summary);
        for (const [title, items] of [
          ['Evidence', advice.evidence],
          ['Still to check', advice.questions]
        ]) {
          if (!items.length) continue;
          const list = aiElement('ul');
          for (const item of items) {
            const row = aiElement('li');
            row.textContent = item;
            list.append(row);
          }
          result.append(aiElement('h4', title), list);
        }
        const labels = {
          database: 'Review database configuration',
          ports: 'Review development ports',
          environment: 'Open environment',
          startup: 'Review startup configuration',
          dependencies: 'Review dependency plan',
          preflight: 'Review startup checks'
        };
        const actions = aiElement('div', undefined, 'ai-controls');
        for (const id of advice.actions) {
          const button = aiElement('button', labels[id], 'text-button');
          button.type = 'button';
          button.addEventListener('click', () => {
            dialog.close();
            void followAction(id);
          });
          actions.append(button);
        }
        result.append(actions);
      }
    );

    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      active?.controller.abort();
      active = undefined;
      ai.setVisible(false);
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
  });

  async function open(source) {
    const project = selectedProject();
    if (!project || reportDialog.open) return;
    const dialog = reportDialog.ensure();
    if (dialog.open) return;
    active?.controller.abort();
    const controller = new AbortController();
    active = { id: project.id, controller };
    preview.textContent = '';
    preview.hidden = download.disabled = true;
    ai.setVisible(false);
    setText(status, 'Preparing diagnostic report…');
    dialog.showModal();
    try {
      const { report, aiReview } = await post(
        '/api/projects/' + encodeURIComponent(project.id) + '/diagnostic-report',
        { source },
        30000,
        controller.signal
      );
      if (controller.signal.aborted || !dialog.open) return;
      preview.textContent = report;
      active.reviewId = aiReview;
      ai.setVisible(Boolean(aiReview));
      preview.hidden = download.disabled = false;
      setText(status, '');
    } catch {
      if (!controller.signal.aborted)
        setText(status, 'Could not prepare the report. Close this window and try again.');
    }
  }

  startupButton.addEventListener('click', () => open('startup'));
  installButton.addEventListener('click', () => open('install'));

  return {
    render(project, actionError) {
      if (reportDialog.open && active?.id !== project?.id) reportDialog.close();
      const error = actionError?.id === project?.id ? actionError : undefined;
      startupButton.hidden = project?.status !== 'failed' && error?.action !== 'start';
      installButton.hidden = project?.dependencies?.status !== 'failed' && !error?.action?.startsWith('install');
    }
  };
}
