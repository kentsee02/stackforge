import { applyI18n } from '/i18n.js';

/**
 * Lazily mounts an allowlisted `<dialog>` template into `document.body` on first use,
 * applies current localization, and attaches listeners via `wire` once.
 * @param {keyof typeof dialogTemplates} id
 * @param {(dialog: HTMLDialogElement) => void} [wire]
 */
export function createLazyDialog(id, wire) {
  const markup = Object.hasOwn(dialogTemplates, id) ? dialogTemplates[id] : undefined;
  if (!markup) throw new Error(`Unknown dialog template #${id}.`);
  /** @type {HTMLDialogElement | undefined} */
  let dialog;

  function ensure() {
    if (dialog) return dialog;
    const existing = document.getElementById(id);
    if (existing instanceof HTMLDialogElement) {
      dialog = existing;
      applyI18n(dialog);
      wire?.(dialog);
      return dialog;
    }
    const template = document.createElement('template');
    template.innerHTML = markup.trim();
    const element = template.content.firstElementChild;
    if (!(element instanceof HTMLDialogElement)) {
      throw new Error(`Invalid dialog template for #${id}.`);
    }
    document.body.append(element);
    dialog = element;
    applyI18n(dialog);
    wire?.(dialog);
    return dialog;
  }

  return {
    ensure,
    get open() {
      return Boolean(dialog?.open);
    },
    close() {
      if (dialog?.open) dialog.close();
    }
  };
}

const checkScheduleDialogMarkup = `
  <dialog id="check-schedule-dialog" class="project-trash-dialog" aria-labelledby="check-schedule-title" aria-describedby="check-schedule-description">
    <h2 id="check-schedule-title" data-i18n="Schedule project check">Schedule project check</h2>
    <p id="check-schedule-description" class="hint" data-i18n="Due checks run while StackForge is open and the project is idle.">Due checks run while StackForge is open and the project is idle.</p>
    <form id="check-schedule-form" method="dialog">
      <label class="inline-field project-trash-field" for="check-schedule-time">
        <span data-i18n="Run at (local time)">Run at (local time)</span>
        <input id="check-schedule-time" type="datetime-local" required autofocus>
      </label>
      <div id="check-schedule-review" hidden>
        <p id="check-schedule-target"></p>
        <code id="check-schedule-command"></code>
        <pre id="check-schedule-script" tabindex="0" hidden></pre>
        <time id="check-schedule-review-time"></time>
      </div>
      <p id="check-schedule-error" class="hint project-operation-error" role="status" hidden></p>
      <div class="project-trash-actions">
        <button type="button" id="check-schedule-cancel" class="secondary" data-i18n="Go back">Go back</button>
        <button type="submit" id="check-schedule-submit" class="secondary" data-i18n="Review schedule">Review schedule</button>
      </div>
    </form>
  </dialog>
`;

const diagnosticReportDialogMarkup = `
  <dialog id="diagnostic-report-dialog" class="project-trash-dialog diagnostic-report-dialog" aria-labelledby="diagnostic-report-title" aria-describedby="diagnostic-report-help">
    <h2 id="diagnostic-report-title" data-i18n="Diagnostic report">Diagnostic report</h2>
    <p id="diagnostic-report-help" data-i18n="Review tool versions, check results, and recognized errors before sharing. The report omits raw logs, commands, and configuration values.">Review tool versions, check results, and recognized errors before sharing. The report omits raw logs, commands, and configuration values.</p>
    <p id="diagnostic-report-status" role="status"></p>
    <pre id="diagnostic-report-content" aria-labelledby="diagnostic-report-title" tabindex="0" hidden></pre>
    <section id="diagnostic-ai" class="ai-panel" aria-labelledby="diagnostic-ai-title" data-ai-submit="Explain failure" data-ai-missing="Preview the diagnostic report first." hidden>
      <h3 id="diagnostic-ai-title" class="ai-panel-title" data-i18n="AI failure explanation">AI failure explanation</h3>
      <p class="hint" data-i18n="Analyzes the redacted report above.">Analyzes the redacted report above.</p>
    </section>
    <form method="dialog" class="project-trash-actions diagnostic-report-actions">
      <button type="submit" class="secondary" data-i18n="Close" autofocus>Close</button>
      <button id="diagnostic-report-download" type="button" class="primary" data-i18n="Download report" disabled>Download report</button>
    </form>
  </dialog>
`;

const projectTrashDialogMarkup = `
  <dialog id="project-trash-dialog" class="project-trash-dialog" aria-labelledby="project-trash-title" aria-describedby="project-trash-description project-trash-path">
    <h2 id="project-trash-title" data-i18n="Delete project?">Delete project?</h2>
    <p id="project-trash-description">The entire local project folder will move to the system trash. You can restore it from there.</p>
    <code id="project-trash-path"></code>
    <form id="project-trash-form" method="dialog">
      <label class="inline-field project-trash-field" for="project-trash-name">
        <span id="project-trash-instruction" data-i18n="Type the project name below to confirm deletion.">Type the project name below to confirm deletion.</span>
        <strong id="project-trash-expected"></strong>
        <input id="project-trash-name" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" required autofocus>
      </label>
      <div class="project-trash-actions">
        <button type="button" id="project-trash-cancel" class="secondary" data-i18n="Go back">Go back</button>
        <button type="submit" id="project-trash-confirm" class="project-trash-confirm" data-i18n="Delete project" disabled>Delete project</button>
      </div>
    </form>
  </dialog>
`;

const databaseDeleteDialogMarkup = `
  <dialog id="database-delete-dialog" class="project-trash-dialog" aria-labelledby="database-delete-title" aria-describedby="database-delete-description">
    <h2 id="database-delete-title" data-i18n="Permanently delete database data volume?">Permanently delete database data volume?</h2>
    <p id="database-delete-description" data-i18n="This permanently deletes the volume below and all of its data. Your project files are kept.">This permanently deletes the volume below and all of its data. Your project files are kept.</p>
    <form id="database-delete-form" method="dialog">
      <label class="inline-field project-trash-field" for="database-delete-name">
        <span data-i18n="Type the volume name below to confirm deletion.">Type the volume name below to confirm deletion.</span>
        <strong id="database-delete-expected"></strong>
        <input id="database-delete-name" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" required autofocus>
      </label>
      <div class="project-trash-actions">
        <button type="button" id="database-delete-cancel" class="secondary" data-i18n="Go back">Go back</button>
        <button type="submit" id="database-delete-submit" class="project-trash-confirm" data-i18n="Delete data volume" disabled>Delete data volume</button>
      </div>
    </form>
  </dialog>
`;

const databaseRestoreDialogMarkup = `
  <dialog id="database-restore-dialog" class="project-trash-dialog" aria-labelledby="database-restore-title" aria-describedby="database-restore-description">
    <h2 id="database-restore-title" data-i18n="Restore database backup">Restore database backup</h2>
    <p id="database-restore-description" data-i18n="Choose a trusted StackForge backup. Preview verifies the backup and target before you confirm the write.">Choose a trusted StackForge backup. Preview verifies the backup and target before you confirm the write.</p>
    <form id="database-restore-form" method="dialog">
      <label id="database-recovery-catalog-field" class="inline-field project-trash-field" for="database-recovery-catalog" hidden>
        <span data-i18n="New database name">New database name</span>
        <input id="database-recovery-catalog" type="text" maxlength="63" autocomplete="off" autocapitalize="none" spellcheck="false">
      </label>
      <label class="inline-field project-trash-field" for="database-restore-file">
        <span data-i18n="Backup file">Backup file</span>
        <input id="database-restore-file" type="file" accept=".sfdb,.dump,.sql" required>
      </label>
      <p id="database-restore-preview" class="hint" role="status"></p>
      <p id="database-dedicated-restore-requirements" class="hint" hidden></p>
      <label id="database-restore-confirm-field" class="inline-field project-trash-field" for="database-restore-name" hidden>
        <span data-i18n="Type the target name below to confirm restoration.">Type the target name below to confirm restoration.</span>
        <strong id="database-restore-expected"></strong>
        <input id="database-restore-name" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" required>
      </label>
      <div class="project-trash-actions">
        <button type="button" id="database-restore-cancel" class="secondary" data-i18n="Go back">Go back</button>
        <button type="submit" id="database-restore-submit" class="secondary" data-i18n="Preview restore" disabled>Preview restore</button>
      </div>
    </form>
  </dialog>
`;

const databaseConnectionDialogMarkup = `
  <dialog id="database-connection-dialog" class="project-trash-dialog" aria-labelledby="database-connection-title" aria-describedby="database-connection-target">
    <h2 id="database-connection-title">Configure database connection</h2>
    <p id="database-connection-target"></p>
    <form id="database-connection-form" method="dialog" autocomplete="off">
      <label class="inline-field project-trash-field" for="database-connection-url">
        <span data-i18n="Database connection URL">Database connection URL</span>
        <input id="database-connection-url" class="database-connection-input" type="password" inputmode="url" autocomplete="new-password" autocapitalize="none" spellcheck="false" maxlength="4096" aria-describedby="database-connection-help" required>
      </label>
      <p id="database-connection-help" class="hint" data-i18n="Paste the URL from your database provider or enter your local connection URL. After saving, you can check the target and preview initialization.">Paste the URL from your database provider or enter your local connection URL. After saving, you can check the target and preview initialization.</p>
      <p id="database-connection-message" class="hint" role="status"></p>
      <div class="project-trash-actions">
        <button type="button" id="database-connection-cancel" class="secondary" data-i18n="Go back">Go back</button>
        <button type="submit" id="database-connection-save" class="secondary" data-i18n="Save and rescan">Save and rescan</button>
      </div>
    </form>
  </dialog>
`;

const postgresSetupDialogMarkup = `
  <dialog id="postgres-setup-dialog" class="project-trash-dialog postgres-setup-dialog" aria-labelledby="postgres-setup-title">
    <h2 id="postgres-setup-title" data-i18n="Set up PostgreSQL">Set up PostgreSQL</h2>
    <p id="postgres-setup-target" class="hint"></p>
    <form id="postgres-setup-form" method="dialog" autocomplete="off">
      <fieldset id="postgres-setup-fields" class="startup-service">
        <legend data-i18n="Local PostgreSQL">Local PostgreSQL</legend>
        <div class="startup-fields">
          <label class="inline-field"><span data-i18n="Host">Host</span><select id="postgres-setup-host"><option>127.0.0.1</option><option>::1</option></select></label>
          <label class="inline-field"><span data-i18n="Port">Port</span><input id="postgres-setup-port" type="number" min="1" max="65535" value="5432" required></label>
          <label class="inline-field"><span data-i18n="Database name">Database name</span><input id="postgres-setup-name" maxlength="63" required></label>
          <label class="inline-field"><span data-i18n="Database user">Database user</span><input id="postgres-setup-user" value="postgres" maxlength="63" required></label>
          <label class="inline-field"><span data-i18n="Database password">Database password</span><input id="postgres-setup-password" type="password" autocomplete="new-password" maxlength="1024"></label>
        </div>
      </fieldset>
      <p id="postgres-setup-status" role="status"></p>
      <div class="project-operation-actions">
        <button id="postgres-setup-edit" type="button" class="text-button" data-i18n="Edit database connection" hidden>Edit database connection</button>
        <button id="postgres-setup-dependencies" type="button" class="text-button" data-i18n="Go to Dependencies" hidden>Go to Dependencies</button>
      </div>
      <div id="postgres-setup-guide" hidden>
        <p class="hint" data-i18n="Install PostgreSQL or run the official image with Docker. Docker can map your local port to port 5432 in the container. StackForge needs the local psql client.">Install PostgreSQL or run the official image with Docker. Docker can map your local port to port 5432 in the container. StackForge needs the local psql client.</p>
        <div class="project-operation-actions"><button id="postgres-setup-development" type="button" class="secondary" data-i18n="Open project PostgreSQL" hidden>Open project PostgreSQL</button><a href="https://www.postgresql.org/download/" target="_blank" rel="noreferrer" data-i18n="Install PostgreSQL">Install PostgreSQL</a><a href="https://hub.docker.com/_/postgres" target="_blank" rel="noreferrer" data-i18n="PostgreSQL Docker guide">PostgreSQL Docker guide</a></div>
      </div>
      <ul id="postgres-setup-migrations" class="check-list"></ul>
      <label class="inline-field project-trash-field" id="postgres-setup-confirm-field" hidden>
        <span data-i18n="Type the target database name to confirm.">Type the target database name to confirm.</span>
        <strong id="postgres-setup-confirm-target"></strong><input id="postgres-setup-confirm" autocapitalize="none" spellcheck="false">
      </label>
      <div class="project-trash-actions">
        <button id="postgres-setup-close" type="button" class="secondary" data-i18n="Close">Close</button>
        <button id="postgres-setup-check" type="submit" class="secondary" data-i18n="Check database">Check database</button>
        <button id="postgres-setup-next" type="button" class="secondary" hidden></button>
      </div>
    </form>
  </dialog>
`;

const developmentPostgresDialogMarkup = `
  <dialog id="development-postgres-dialog" class="project-trash-dialog postgres-setup-dialog" aria-labelledby="development-postgres-dialog-title">
    <h2 id="development-postgres-dialog-title"></h2>
    <p class="hint" id="development-postgres-dialog-target"></p>
    <p class="hint" id="development-postgres-dialog-connection" hidden></p>
    <form id="development-postgres-confirm-form">
      <div id="development-postgres-terms" hidden>
        <a id="development-postgres-terms-link" target="_blank" rel="noopener noreferrer" data-i18n="SQL Server Developer license terms">SQL Server Developer license terms</a>
        <label>
          <input id="development-postgres-accept-terms" type="checkbox">
          <span data-i18n="I accept the SQL Server Developer license terms.">I accept the SQL Server Developer license terms.</span>
        </label>
      </div>
      <label class="inline-field project-trash-field">
        <span id="development-postgres-confirm-hint"></span>
        <strong id="development-postgres-confirm-target"></strong>
        <input id="development-postgres-confirm" autocomplete="off" autocapitalize="none" spellcheck="false" required>
      </label>
      <div class="project-trash-actions">
        <button id="development-postgres-cancel" type="button" class="secondary" data-i18n="Cancel">Cancel</button>
        <button id="development-postgres-apply" type="submit"></button>
      </div>
    </form>
  </dialog>
`;

const cloudDatabaseDialogMarkup = `
  <dialog id="cloud-database-dialog" class="project-trash-dialog postgres-setup-dialog" aria-labelledby="cloud-database-dialog-title">
    <h2 id="cloud-database-dialog-title"></h2>
    <p id="cloud-database-dialog-target" class="hint"></p>
    <form id="cloud-database-confirm-form">
      <p id="cloud-database-delete-warning" class="hint" hidden data-i18n="This permanently deletes this Neon project and its database.">This permanently deletes this Neon project and its database.</p>
      <label id="cloud-database-usage-label" hidden>
        <input id="cloud-database-usage" type="checkbox">
        <span data-i18n="I reviewed the Neon organization plan and confirm that creation counts toward its usage.">I reviewed the Neon organization plan and confirm that creation counts toward its usage.</span>
      </label>
      <label class="inline-field project-trash-field">
        <span id="cloud-database-confirm-hint"></span>
        <strong id="cloud-database-confirm-target"></strong>
        <input id="cloud-database-confirm" autocomplete="off" autocapitalize="none" spellcheck="false" required>
      </label>
      <div class="project-trash-actions">
        <button id="cloud-database-cancel" type="button" class="secondary" data-i18n="Cancel">Cancel</button>
        <button id="cloud-database-apply" type="submit"></button>
      </div>
    </form>
  </dialog>
`;

const dialogTemplates = {
  'check-schedule-dialog': checkScheduleDialogMarkup,
  'diagnostic-report-dialog': diagnosticReportDialogMarkup,
  'project-trash-dialog': projectTrashDialogMarkup,
  'database-delete-dialog': databaseDeleteDialogMarkup,
  'database-restore-dialog': databaseRestoreDialogMarkup,
  'database-connection-dialog': databaseConnectionDialogMarkup,
  'postgres-setup-dialog': postgresSetupDialogMarkup,
  'development-postgres-dialog': developmentPostgresDialogMarkup,
  'cloud-database-dialog': cloudDatabaseDialogMarkup
};
