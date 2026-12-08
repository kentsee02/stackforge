import { errorMessage, post } from '/api.js';
import { setText } from '/i18n.js';
import { labelledMigrationControl } from '/projects/migration-history.js';

const statuses = {
  pending: 'Drizzle migrations are pending for this database.',
  current: 'All local Drizzle migrations match the database history.',
  applied: 'Drizzle migrations were applied and verified.',
  'rollback-planned': 'Review the Drizzle rollback before confirming.',
  'rolled-back': 'Rollback finished and the database history was verified.',
  'apply-failed': 'Could not complete the Drizzle migration. Check the database and preview again.',
  'apply-unverified': 'The migration transaction finished. Check again to verify the database history.',
  'files-unavailable': 'The PostgreSQL Drizzle journal or one of its SQL files could not be verified.',
  'dialect-preview': 'Drizzle v1 migration files are available for review.',
  'configuration-needed': 'Save a supported direct PostgreSQL URL in the displayed variable, then check again.',
  'environment-conflict': 'The connection variable has conflicting sources. Resolve them and check again.',
  'remote-target': 'Choose a local PostgreSQL URL to verify migration history.',
  'history-conflict':
    'Database history and local migration files could not be matched. Review the target before migrating.',
  'loopback-ambiguous': 'Both IPv4 and IPv6 are listening. Use an explicit loopback address in the database URL.',
  'docker-unreachable':
    'Open Project PostgreSQL and verify that the container is running and its port is reachable.',
  authentication: 'PostgreSQL rejected the username or password.',
  database: 'The configured PostgreSQL database is missing.',
  server: 'No server responded on this port. Start PostgreSQL and check again.',
  permission: 'PostgreSQL denied access. Check the account permissions or server access rules.',
  tls: 'PostgreSQL could not establish the requested TLS connection.',
  client: 'Install psql and add it to PATH to check this database.',
  connection: 'Could not verify the PostgreSQL connection.'
};

const states = { applied: 'Applied', pending: 'Pending', unverified: 'Unverified' };
const mysqlStatuses = {
  'files-unavailable': 'The MySQL Drizzle journal or one of its SQL files could not be verified.',
  'configuration-needed': 'Save a supported direct MySQL URL in the displayed variable, then check again.',
  'remote-target': 'Choose a local MySQL URL to verify migration history.',
  'docker-unreachable': 'Open Project MySQL and verify that the container is running and its port is reachable.',
  'project-mysql-required': 'To apply these migrations, configure a project-owned MySQL database.',
  'history-upgrade-required':
    'Upgrade the legacy MySQL migration history with Drizzle before using these v1 folders.',
  'unscoped-account': 'MySQL migrations require an account with grants restricted to the target database.',
  'recovery-required':
    'MySQL may have committed some changes. Check the target and restore a verified backup to an empty project database before retrying.',
  'apply-unverified': 'MySQL changes ran, but the resulting migration history could not be verified.',
  authentication: 'MySQL rejected the username or password.',
  database: 'The configured MySQL database is missing.',
  server: 'No server responded on this port. Start MySQL and check again.',
  permission: 'MySQL denied access. Check the account permissions or server access rules.',
  tls: 'MySQL could not establish the requested TLS connection.',
  client: 'Install mysql and add it to PATH to check this database.',
  connection: 'Could not verify the MySQL connection.'
};
const sqliteStatuses = {
  'files-unavailable': 'The SQLite Drizzle journal or one of its SQL files could not be verified.',
  'configuration-needed': 'Choose a SQLite database file inside the project, then check again.',
  'history-upgrade-required':
    'Upgrade the legacy SQLite migration history with Drizzle before using these v1 folders.',
  'sqlite-file-invalid': 'SQLite could not read or verify the database file.',
  'sqlite-locked': 'The SQLite database is locked. Stop the writer or retry.',
  'sqlite-runtime': 'Use Node.js 24.10 or later to apply SQLite migrations in StackForge.',
  'sqlite-sql-blocked': 'SQLite rolled back the batch because it contains unsupported migration commands.',
  'sqlite-foreign-keys':
    'SQLite rolled back the migration because the resulting data failed its foreign key check.',
  'apply-failed': 'Could not apply the SQLite migrations. The batch was rolled back.',
  'apply-unverified': 'SQLite changes ran, but the resulting migration history could not be verified.'
};
const tursoStatuses = {
  'files-unavailable': 'The Turso Drizzle journal or one of its SQL files could not be verified.',
  'hosted-preview':
    'Save a Turso database URL and database token in the variables declared by the Drizzle configuration to check hosted history.',
  'hosted-review': 'Review the Turso host and token variable before connecting to read migration history.',
  'hosted-configuration-needed':
    'The reviewed Turso connection settings are unavailable. Check the project configuration again.',
  'hosted-authentication': 'Turso rejected the database token. Check the token and its access to this database.',
  'hosted-target-missing': 'The reviewed Turso database is unavailable at this hostname.',
  'hosted-unreachable': 'Could not verify Turso migration history over HTTPS.',
  'history-upgrade-required':
    'Upgrade the legacy Turso migration history with Drizzle before using these v1 folders.'
};
const dialectStatuses = {
  'files-unavailable': 'The Drizzle v1 migration files could not be verified.',
  'dialect-remote-target': 'Use a supported loopback target to verify this migration history.',
  'dialect-target-mismatch': 'The server does not match the selected database dialect or catalog.',
  'dialect-connection': 'Could not verify the configured Drizzle database.',
  'history-upgrade-required':
    'Upgrade the legacy migration history with Drizzle before checking these v1 folders.',
  authentication: 'The database rejected the configured username or password.',
  database: 'The configured database is missing.',
  server: 'No database server responded on the configured port.',
  permission: 'The database did not grant permission to read migration history.',
  tls: 'The database could not establish the requested TLS connection.',
  client: 'Install the database command-line client and add it to PATH.',
  connection: 'Could not verify the configured Drizzle database.'
};

export function drizzlePreview(projectId, requirement) {
  const details = document.createElement('details');
  details.className = 'migration-preview drizzle-preview';
  const summary = document.createElement('summary');
  const target = document.createElement('p');
  const databaseFile = document.createElement('input');
  const databaseChoice = labelledMigrationControl('SQLite file path inside the project', databaseFile);
  const status = document.createElement('p');
  const cancel = document.createElement('button');
  const files = document.createElement('ul');
  const refresh = document.createElement('button');
  const checkHosted = document.createElement('button');
  const rollbackSettings = document.createElement('fieldset');
  const revision = document.createElement('select');
  const scriptFile = document.createElement('input');
  const previewRollback = document.createElement('button');
  const form = document.createElement('form');
  const fields = document.createElement('fieldset');
  const hint = document.createElement('p');
  const review = document.createElement('pre');
  const range = document.createElement('p');
  const risk = document.createElement('p');
  const label = document.createElement('label');
  const prompt = document.createElement('span');
  const confirm = document.createElement('input');
  const apply = document.createElement('button');
  databaseChoice.hidden = true;
  databaseFile.maxLength = 320;
  databaseFile.autocomplete = 'off';
  databaseFile.spellcheck = false;
  target.className = 'hint';
  target.hidden = true;
  status.className = 'hint';
  status.setAttribute('role', 'status');
  cancel.type = 'button';
  cancel.className = 'secondary';
  cancel.hidden = true;
  setText(cancel, 'Cancel migration operation');
  files.className = 'check-list';
  refresh.className = 'secondary';
  refresh.type = 'button';
  refresh.hidden = true;
  checkHosted.className = 'secondary';
  checkHosted.type = 'button';
  checkHosted.hidden = true;
  setText(checkHosted, 'Check hosted migration history');
  form.hidden = true;
  rollbackSettings.className = 'drizzle-confirmation';
  rollbackSettings.hidden = true;
  scriptFile.maxLength = 380;
  scriptFile.autocomplete = 'off';
  scriptFile.spellcheck = false;
  previewRollback.type = 'button';
  previewRollback.className = 'secondary';
  previewRollback.disabled = true;
  setText(previewRollback, 'Preview rollback plan');
  rollbackSettings.append(
    labelledMigrationControl('Target revision', revision),
    labelledMigrationControl('Rollback SQL file relative to the project', scriptFile),
    previewRollback
  );
  fields.className = 'drizzle-confirmation';
  hint.className = 'hint';
  review.className = 'drizzle-sql-review';
  range.className = 'hint';
  risk.className = 'hint';
  label.className = 'inline-field';
  confirm.autocomplete = 'off';
  confirm.spellcheck = false;
  confirm.required = true;
  apply.className = 'primary';
  apply.disabled = true;
  apply.type = 'submit';
  setText(hint, 'Review the listed SQL files before applying them.');
  setText(prompt, 'Type the target database name to confirm.');
  setText(apply, 'Apply Drizzle migrations');
  label.append(prompt, confirm);
  fields.append(hint, label, apply);
  form.append(range, review, risk, fields);
  setText(summary, 'Preview Drizzle migrations');
  setText(refresh, 'Check again');
  details.append(
    summary,
    target,
    status,
    databaseChoice,
    cancel,
    files,
    rollbackSettings,
    form,
    refresh,
    checkHosted
  );
  let active, plan, hostedPlan;

  async function load(approval, selection) {
    if (active) return;
    const operation = new AbortController();
    active = operation;
    cancel.hidden = false;
    plan = undefined;
    hostedPlan = undefined;
    checkHosted.hidden = true;
    refresh.hidden = true;
    form.hidden = true;
    rollbackSettings.disabled = true;
    if (!approval) {
      target.hidden = true;
      files.replaceChildren();
    }
    setText(
      status,
      approval
        ? selection
          ? 'Running the migration tool and verifying database history…'
          : 'Applying Drizzle migrations…'
        : 'Reading migration files and database history…'
    );
    try {
      const endpointName = approval ? 'database-drizzle-apply' : 'database-drizzle-preview';
      const result = await post(
        '/api/projects/' + projectId + '/' + endpointName,
        {
          requirementId: requirement.id,
          ...selection,
          ...approval,
          ...(!databaseChoice.hidden && databaseFile.value.trim() && { databaseFile: databaseFile.value.trim() })
        },
        approval ? 170000 : 60000,
        operation.signal
      );
      const endpoint = result.target;
      const address = endpoint?.host && (endpoint.host.includes(':') ? '[' + endpoint.host + ']' : endpoint.host);
      target.textContent = [
        result.variable,
        endpoint?.path ??
          (address && (result.engine === 'turso' ? address : address + ':' + endpoint.port + '/' + endpoint.name)),
        result.tokenVariable,
        result.history
      ]
        .filter(Boolean)
        .join(' · ');
      target.hidden = false;
      databaseChoice.hidden = !result.chooseFile;
      const mysql = result.engine === 'mysql';
      const sqlite = result.engine === 'sqlite';
      const additional = ['cockroach', 'singlestore', 'mssql'].includes(result.engine);
      const engineStatuses = additional
        ? dialectStatuses
        : { mysql: mysqlStatuses, sqlite: sqliteStatuses, turso: tursoStatuses }[result.engine];
      setText(status, [
        engineStatuses?.[result.status] || statuses[result.status],
        result.sources?.join(', '),
        result.applyBlocked &&
          'This batch contains SQL outside the supported migration commands for this database.'
      ]);
      hostedPlan = result.historyPlan;
      checkHosted.hidden = !hostedPlan;
      files.replaceChildren();
      for (const migration of result.migrations ?? []) {
        const row = document.createElement('li');
        const state = document.createElement('strong');
        setText(state, states[migration.state]);
        row.append(state, ' · ', migration.file);
        files.append(row);
      }
      const previous = revision.value;
      const choices = (result.rollbackTargets ?? []).map(tag => {
        if (tag !== null) return new Option(tag, tag);
        const option = new Option('', '');
        setText(option, 'Before the first migration');
        return option;
      });
      revision.replaceChildren(...choices);
      if (choices.some(option => option.value === previous)) revision.value = previous;
      rollbackSettings.hidden = !choices.length;
      if (result.planId) {
        plan = { id: result.planId, name: endpoint.name, selection };
        review.hidden = risk.hidden = !result.reviewSql;
        review.textContent = result.reviewSql ?? '';
        setText(
          risk,
          mysql
            ? 'Back up the database before applying. MySQL schema changes can commit even when a later statement fails.'
            : result.rebuild
              ? 'Back up the SQLite file before applying. StackForge checks copied row counts and foreign keys before committing the table rebuild.'
              : sqlite
                ? 'Back up the SQLite file before applying. If the selected file is missing, StackForge will create it.'
                : 'Review the full SQL and back up this project database. The migration may change or remove existing data.'
        );
        range.hidden = !result.toRevision;
        range.textContent = result.toRevision ? result.fromRevision + ' → ' + result.toRevision : '';
        setText(apply, selection ? 'Run reviewed rollback' : 'Apply Drizzle migrations');
        confirm.value = '';
        apply.disabled = true;
        form.hidden = false;
      }
    } catch (error) {
      setText(
        status,
        operation.signal.aborted
          ? 'Cancellation requested. Check database history before starting again.'
          : errorMessage(error)
      );
    } finally {
      refresh.hidden = false;
      rollbackSettings.disabled = false;
      cancel.hidden = true;
      active = undefined;
    }
  }
  details.addEventListener('toggle', () => {
    if (details.open) void load();
  });
  refresh.addEventListener('click', () => void load());
  checkHosted.addEventListener('click', () => {
    if (hostedPlan) void load(undefined, { historyCheck: hostedPlan });
  });
  cancel.addEventListener('click', () => active?.abort());
  const updateRollback = () => {
    previewRollback.disabled = !scriptFile.value.trim();
    if (plan?.selection) {
      form.hidden = true;
      plan = undefined;
    }
  };
  revision.addEventListener('change', updateRollback);
  databaseFile.addEventListener('input', () => {
    form.hidden = true;
    plan = undefined;
  });
  scriptFile.addEventListener('input', updateRollback);
  previewRollback.addEventListener(
    'click',
    () =>
      void load(undefined, {
        operation: 'rollback',
        revision: revision.value || null,
        scriptFile: scriptFile.value.trim()
      })
  );
  confirm.addEventListener('input', () => {
    apply.disabled = !plan || confirm.value !== plan.name;
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (plan && confirm.value === plan.name)
      void load({ planId: plan.id, confirmName: confirm.value }, plan.selection);
  });
  return details;
}
