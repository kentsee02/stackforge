# StackForge delivery history

This archive preserves release work and regression notes. Current priorities are in the [product backlog](PRODUCT-BACKLOG.md). Reproducible adapter cases are in the [migration test matrix](MIGRATION-TEST-CASES.md).

## Unreleased

Post-1.0.0 development changes on `main` are recorded here without changing `package.json` or `package-lock.json` until a dedicated release commit is prepared under the [release versioning policy](RELEASING.md#versioning-policy-100).

## v1.0.0 First stable release

- Stabilize the complete StackForge 1.0 surface since `v0.73.1`: full-stack generation across Vue/React and Spring Boot, Express, NestJS, FastAPI, and ASP.NET Core with PostgreSQL, MySQL, SQL Server, and SQLite support; resumable task execution and cancellation; clone preparation; local Ollama AI assistance; diagnostic reports; and the shared workspace hardening across `v0.74.0`–`v0.84.0`.
- Harden Docker SQL readiness probes (`8s` timeout plus single retry after `300ms` backoff in [docker-transfer.mjs](../src/database/backup/docker-transfer.mjs)), extend full three-platform unit/Keychain CI coverage, and verify in-place workspace upgrade and rollback from `v0.73.1` via [workspace-upgrade.mjs](../scripts/integration/workspace-upgrade.mjs).
- Adopt strict SemVer 2.0.0 release-driven versioning in [RELEASING.md](RELEASING.md#versioning-policy-100), align [CONTRIBUTING.md](../CONTRIBUTING.md) static-check documentation with the 33 strict modules, and synchronize `ARCHITECTURE.md` (`1.7` at `v1.0.0`).

## v0.84.0 Reliability, security hardening, frontend modularization, and 1.0 polish

- Add macOS Keychain storage (`add-generic-password -i`), combined stderr capture, read-back validation, and orphan rollback cleanup on verification failure in [vault.mjs](../src/database/security/vault.mjs), covered across full unit tests and [macos-keychain.mjs](../scripts/integration/macos-keychain.mjs) on macOS CI.
- Harden runtime lifecycle and filesystem safety: idempotent signal shutdown with immediate `closeIdleConnections()` ([server.mjs](../src/http/server.mjs), [launcher.mjs](../scripts/launcher.mjs)), unified atomic JSON writes ([atomic-file.mjs](../src/platform/atomic-file.mjs)), scheduled check and terminal job retention pruning ([scheduled-checks.mjs](../src/projects/scheduled-checks.mjs), [job-store.mjs](../src/generation/job-store.mjs)), hash-cached Windows npm helper binaries under `.stackforge/bin/` with temp fallback ([windows-npm.mjs](../src/platform/windows-npm.mjs)), idempotent Express shutdown with safe database close, and `scripts/dev.mjs` child-exit waiting with POSIX `SIGKILL` escalation ([templates.mjs](../src/generation/templates.mjs)).
- Strengthen security and architecture boundaries: eliminate `src/` imports from `public/` ([workspace-labels.mjs](../src/contracts/workspace-labels.mjs), [check-architecture.mjs](../scripts/check-architecture.mjs)), compare write tokens with `crypto.timingSafeEqual`, filter normal client aborts from unhandled 500 error logs ([router.mjs](../src/http/router.mjs)), expand secret redaction ([log-redaction.mjs](../src/platform/log-redaction.mjs)), and decompose database discovery, development engines, and native SQL migrations.
- Accelerate checks and improve frontend efficiency: add in-memory `ETag` (`304`) caching with `STACKFORGE_DEV=1` bypass ([assets.mjs](../src/http/assets.mjs)), move modal `<dialog>` templates to allowlisted lazy templates ([dialogs.js](../public/projects/dialogs.js)), split `public/create/` into focused modules, adopt structured `apiError` / `messageCodes` with nested error translation across the UI, lazy-load `messages.js` with `stackforge:i18n-ready`, replace serial `node --check` spawns with AST parsing ([check-syntax.mjs](../scripts/check-syntax.mjs)), parallelize `npm run check:types` ([check-types.mjs](../scripts/check-types.mjs)), and expand [tsconfig.strict.json](../tsconfig.strict.json) to 33 strict modules.

## v0.83.0 Full type checking, shared workspace layer, formatting, and English source keys

- Enable `checkJs: true` across all backend modules under `src/` and `public/shared/api.js` (`tsconfig.check.json`), while retaining `strict: true` contract checks (`tsconfig.strict.json`) on core routing, identity, project, database, and port modules.
- Extract shared repository scanning and folder verification into `src/workspace/` and shared record/port contracts into `src/contracts/`, eliminating direct imports from `src/projects/` inside `src/database/` and enforcing the boundary with an AST-based `scripts/check-architecture.mjs`.
- Standardize all source code and HTML templates on English source keys enforced by `scripts/check-localization.mjs` while keeping legacy Chinese task log translation in `public/shared/messages.js`.
- Add Prettier formatting enforcement (`npm run format`, `npm run format:check`), expand `scripts/clean-work.mjs` across historical `work/` fixtures with `--measure` and `--apply-all`, and verify all static gates with `test/platform/static-checks.test.mjs`.

## v0.82.0 Shared workspace and database workflows

- Use the same sidebar and top bar across the seven workspace pages. Preserve the active navigation link, the creation page requirements, and the language selector on each page.
- Route browser requests and database archive transfers through one client. Reuse the local write token in memory. Refresh and retry once when the server rejects an outdated token before running the requested operation.
- Split the database workflow and Projects panel by responsibility. Keep transfers and writes under one operation registry, and retain target verification, approval, and confirmation rules. [Code map](CODE-MAP.md)
- Retry transient Windows directory locks in the native database acceptance test before checking replacement-directory protection.

## v0.81.0 Checked contracts and module boundaries

- Declare HTTP methods, bodies, and operation guards at each route. Keep the existing local write authorization and database archive checks in the corresponding request flow.
- Inject database discovery and lifecycle capabilities from the composition root. The architecture check prevents Projects and Generation from importing database implementations.
- Check JSDoc contracts for project records, folder identity, database bindings, initialization plans, and HTTP dispatch in CI. TypeScript is a development dependency and emits no files. [Code map](CODE-MAP.md)

## v0.80.0 Release 1.0 maintenance baseline

- Give authenticated backup previews and restore uploads a bounded receive window. Keep the shorter deadline for ordinary requests. Return sanitized project-view errors and a generic response for unexpected exceptions.
- Verify Windows Maven wrapper paths with spaces and special characters. Keep detected goals and switches as validated arguments.
- Define the [release 1.0 boundary](../ARCHITECTURE.md#14-release-10-boundary), add repository formatting rules, and document [build artifact cleanup for integration runs](CREATED-STACK-TESTS.md#reclaiming-test-build-artifacts).

## v0.79.4 Shared local AI settings

- Save one default Ollama model in Settings for the three AI workflows. Workspace panels show a setup link and explain when the provider or saved model is unavailable. [Local AI settings](LOCAL-AI.md)

## v0.79.3 Dependency installation recovery

- Repair incomplete npm and uv installs for generated stacks. Reinstall locked uv dependencies in detected import plans. Preserve cancellation and give newer startup diagnostics priority over older install records. [Real-stack recovery test](CREATED-STACK-TESTS.md#fastapi)
- Fold the import startup assistant by default after detection.

## v0.79.2 Visible local AI controls

- Show the AI controls directly in creation, detected startup options, and diagnostic reports. [AI setup and workflows](LOCAL-AI.md)

## v0.79.1 Windows native database test cleanup

- Retry transient filesystem errors when removing native database test directories after shutdown. The Windows regression test holds a real directory handle until the first deletion attempt fails, then verifies that cleanup completes after the handle is released.

## v0.79.0 Local AI assistance

- Explain a reviewed diagnostic report, suggest a supported creation stack, and draft startup settings from detected options with a local Ollama model. [Local AI setup and verification](LOCAL-AI.md)

## v0.78.0 Clone preparation, SQL Server recovery, and task-list starter

- Review and prepare a freshly cloned StackForge project, including missing local environment configuration, dependencies, and startup verification.
- Back up generated SQL Server Compose databases and restore to a verified empty catalog.
- Generate an optional Vue, Express, and SQLite task list with an API and browser-verified persistence. [Generated stack acceptance](CREATED-STACK-TESTS.md)

## v0.77.0 SQLite for all generated backends

- Add SQLite to Spring Boot, Express, and NestJS. The templates initialize the same project-relative database file as FastAPI and ASP.NET Core.
- Keep SQLite inspection and archive operations compatible with Node.js 22.12 by reading the schema in bounded pages on that version.
- Verify project creation, isolated tests, a live query, file discovery, and recovery of an application row from backup. [Generated stack acceptance](CREATED-STACK-TESTS.md)

## v0.76.0 Database choices for project creation

- Add PostgreSQL, MySQL, and SQLite to ASP.NET Core.
- Add SQL Server to Spring Boot, Express, NestJS, and FastAPI, using the existing project-owned container and license confirmation.
- Verify all seven combinations through project creation, dependency installation, build and tests, and live database queries. [Generated stack acceptance](CREATED-STACK-TESTS.md)

## v0.75.0 Additional project generators

- Generate FastAPI projects with uv, Swagger, HTTP tests, and optional MySQL or PostgreSQL. Pair the API with either TypeScript frontend or generate it on its own.
- Add SQLite for generated FastAPI projects. The file is created at startup and participates in the existing inspection, backup, and restore workflow.
- Generate .NET 10 ASP.NET Core Web API projects with OpenAPI and HTTP tests. Offer an optional SQL Server 2022 Developer container with explicit license acceptance, application database initialization and managed lifecycle controls. [Generated stack acceptance](CREATED-STACK-TESTS.md)

## v0.74.0 Upgrade, release checks, and diagnostic reports

- Verify upgrade and rollback from the v0.73.0 and v0.73.1 releases with the same registered project, startup configuration, task history, and real SQLite binding. Document the in-place upgrade required by native project database storage. [Upgrade and rollback](WORKSPACE-UPGRADE.md)
- Require a clean ZIP launch on Windows, macOS, and Linux before GitHub Actions creates a release draft. [Release workflow](RELEASING.md) · [Three-platform acceptance](https://github.com/kentsee02/stackforge/actions/runs/47495869977)
- Preview and download a diagnostic report after dependency or startup failures. It includes tool versions, startup check results, and recognized error signals while omitting raw project data and log text. [Report and test cases](DIAGNOSTIC-REPORT.md)

## v0.73.1 Workspace controls

- Unify dropdowns across language, settings, filters, project startup, and database forms. Style supported menus in both themes and retain native keyboard and form behavior.
- Clarify the active preset on the Create page and group related controls in Settings.

## v0.73.0 Self-managed remote SQL Server recovery

- Save a verified TLS SQL Server 2022 profile and separate credentials for a private, versioned S3-compatible bucket. Confirm the bucket's policy and ACL before any recovery transfer.
- Download a copy-only, checksummed backup and verify it in an isolated SQL Server container. Bind restore approval to the archive bytes, remote instance and source database, and an exact new catalog. Compare the exact staged object before and after the restricted restore, confirm the recovered inventory, and remove only the recorded temporary object versions.
- Exercise the real SQL Server S3 connector against an isolated storage service built from pinned source. Reject a hostname mismatch, a bucket that permits anonymous reads, a modified archive and an occupied destination. [Acceptance run](https://github.com/kentsee02/stackforge/actions/runs/47357321646) · [Recovery test cases](REMOTE-SQL-SERVER-RECOVERY-TEST-CASES.md)

## v0.72.0 Native Windows SQL Server recovery

- Back up an existing Windows SQL Server 2022 database from **Database discovery** using its configured SQL or Windows login. Verify the native service behind the loopback connection and stage the archive in a protected NTFS directory.
- Preview the archive in an isolated SQL Server instance. Confirm the exact new database name and restore to the verified instance's default data and log directories. Validate catalog integrity and object inventory before enabling normal access.
- Verify login and file permission boundaries, folder identity, approval binding, and recovery of a row and stored procedure on disposable Windows SQL Server Developer instances. Verify the Windows archive again with the production Docker verifier on Ubuntu. [Acceptance run](https://github.com/kentsee02/stackforge/actions/runs/47347635650) · [Recovery test cases](SQL-SERVER-RECOVERY-TEST-CASES.md)

## v0.71.2 AWS-region Turso connection review

- Accept Turso Cloud database addresses that include a provider AWS region label. Keep HTTPS certificate validation, exact-host review, and redirect rejection in place. The Turso acceptance preflight verifies the designated group and test database through read-only requests.
- Verify Peerly migration history on Turso Cloud Free in AWS Singapore. Confirm that a read-only database token rejects writes and access to the restored database. Restore a fresh database to a selected timestamp and verify the earlier data and migration history. Recheck group and database identities and confirm both disposable databases were removed. [Live acceptance run](https://github.com/kentsee02/stackforge/actions/runs/47301004319)

## v0.71.1 Live Neon acceptance

- Use the Neon plan's default autosuspend setting. The Free organization rejected an explicit autosuspend interval. Surface the provider's precondition rejection and leave the action ready for a new review.
- Complete the disposable lifecycle on Neon Free in AWS Singapore with the pinned Next.js SaaS Starter. Verify TLS hostname and certificate trust, save `POSTGRES_URL`, write data, suspend and restart the compute, verify persistence, and confirm deletion. [Live acceptance run](https://github.com/kentsee02/stackforge/actions/runs/47266847633)

## v0.71.0 Neon database lifecycle preview

- Review one dedicated PostgreSQL project for a detected service in an import or clone. Save the organization key separately from the application connection. Bind the project, branch, endpoint and catalog before start, suspend, connection setup or deletion.
- Reconcile an uncertain creation by refreshing the original recorded request. Keep the cloud registration until the provider confirms deletion. Require approval for creation and deletion and verify the two review dialogs in English and Chinese.
- The [cloud database test cases](CLOUD-DATABASE-TEST-CASES.md) record the automated API and browser coverage and the manual acceptance procedure for a disposable Neon organization.
- Give each scheduled check an exclusive dispatch claim so concurrent Windows servers cannot both execute it. An interrupted claim is recorded as failed and can be reviewed before scheduling a fresh run.

## v0.70.0 Additional Drizzle dialects

- Review and check Turso migration history explicitly. The integration uses Peerly's public migration files and the real libSQL engine with signed database-scoped credentials. It verifies the history again after restoring a stopped store. Turso Cloud account permissions and provider-managed restore require an authorized cloud test account.
- Check v1 CockroachDB and SingleStore history with the engine's own catalog and authentication. The integration generates and applies migrations using Drizzle v1 RC tooling and verifies recovered history and data. SingleStore coverage uses logical export and recovery on the Dev Image.
- Review and apply eligible v1 SQL Server batches on a project-owned instance. Verify history under the database lock before committing and after verified archive recovery. See the [Drizzle acceptance cases](MIGRATION-TEST-CASES.md#adapter-specific-cases).

## v0.69.2 Windows native MySQL shutdown

- Wait for the verified Windows MySQL process to exit after it removes its PID file. This gives it time to release the database files before the next start or cleanup.

## v0.69.1 Native tool detection and dependency downloads

- Give installed database tools time to report their versions on a busy host. Report an unsuccessful probe separately from a missing installation.
- Retry temporary HTTP server failures while downloading generator metadata or templates. Keep regular failures and cancellation visible.

## v0.69.0 Project-owned native PostgreSQL and MySQL

- Import or clone a project, choose a detected database service, then preview a native instance using matching installed tools. Start, stop, save an eligible data source, and delete after confirming the owned data directory. Validate the server identifier and directory identity before using the instance. The instance listens on IPv4 loopback and holds credentials in Windows DPAPI or Linux Secret Service.
- Real engine coverage uses PostgreSQL 17.12 and MySQL 8.4.13 on Windows Server 2025, and PostgreSQL 16.16 and MySQL 8.0.46 on Ubuntu 24.04. The CI fixtures verify scoped login, reconnection after restarting StackForge, instance restart, invalid approval, shared use, replaced data directories, deletion, and credential removal. English and Chinese browser tests cover the native selector and review. [Windows job](https://github.com/kentsee02/stackforge/actions/runs/47151661185/job/144414475829) · [Ubuntu job](https://github.com/kentsee02/stackforge/actions/runs/47151661185/job/144414476043)
- SQL archive transfers use the existing local connection workflow with matching installed tools and current database grants. Docker-specific migration execution and recovery stay in the Docker workflows.

## v0.68.0 Deferred project checks

- Schedule a build, test, or lint check for a local date and time. Review the actual command and target before confirming. View and cancel scheduled checks from Tasks.
- Preserve waiting checks across restarts and use the existing operation to dispatch when the project is idle. Reverify the approved check and its directory before launching. The integration tests exercise duplicate confirmation, concurrent dispatch, interrupted claims, stale check definitions, and replaced project directories.

## v0.67.1 External SQL Server recovery assessment

- Documented the different identity, permissions, TLS and storage requirements for native and remote SQL Server. Project-owned recovery remains the available StackForge archive workflow. Native connection checks now explain that boundary.
- Extended the disposable SQL Server 2022 integration to verify that a scoped backup operator can create a checksummed backup on the server, fails restore metadata checks, and cannot connect without certificate trust. The suite also verifies that recreating a catalog changes its GUID and that both external binding types reject archive requests.

## v0.67.0 Project-owned Redis and verified RDB recovery

- Provision a standalone Redis 8.0 instance for a detected service and save a scoped connection to an eligible Git-ignored environment file. Recognize Redis alongside a primary database in the same service directory.
- Download a checksummed RDB archive, load it in an isolated container and restore verified keys to an empty project instance. Retain absolute key expirations and verify the supported data types, persistence and shared-use protections. See the [Redis test cases](REDIS-TEST-CASES.md).

## v0.66.0 Project-owned MongoDB backup and restore

- Provision one standalone MongoDB 8.0 instance for a detected service in an imported or cloned project. Save a scoped connection to an eligible Git-ignored environment file and verify the container, local volume, and database collection identity.
- Download a checksummed logical archive, preview a restore in a network-isolated container, and confirm a write to an empty verified instance. Verify BSON collections, document counts and indexes. See the [MongoDB test cases](MONGODB-TEST-CASES.md).

## v0.65.0 Project-owned SQL Server backup and restore

- Download a checksummed full SQL Server 2022 backup after restoring it in an isolated container and verifying integrity and the object inventory.
- Preview a trusted archive and confirm an empty project catalog by name. Recheck shared use, archive identity, container and volume ownership, and catalog identity. Record the catalog GUID after recovery.
- Exercise native recovery of table data, a stored procedure, and EF Core history in the SQL Server integration job.

## v0.64.0 Workspace settings

- Switch the workspace between English and Chinese or between Light, Dark, and the operating system theme. Keep the existing default appearance and language.
- View the effective default creation folder and manage the remembered folder from Settings. Reuse the same stored locations as Create.
- Opt in to in-app notices for new task outcomes. Show issues only or include successes, link to Tasks, and avoid replaying notices during page navigation.

## v0.63.2 Java CI Maven distribution mirror

- Use the Google Cloud Maven Central mirror for Wrapper bootstrap in the Java integration job after Maven Central returned HTTP 429 on GitHub runners. Generated projects keep their upstream Wrapper configuration.

## v0.63.1 Maven Wrapper download diagnostics

- Retry the Wrapper's wget and curl distribution download failures with a longer cancellable wait.
- Show download errors and retry events in the Java CI job. Retry transient HTTP responses in the downloader while keeping the generated project's Maven Wrapper, distribution, and Spring Boot tests.

## v0.63.0 Integrations and launcher landing page

- Open the dashboard on fresh launches and when reusing a running service.
- Show Git, GitHub CLI, Docker CLI, Compose, the local Docker Engine, and desktop capability status in one bilingual workspace. Verify the active GitHub account on request.
- Retry Maven Wrapper distribution download failures during dependency prefetch with bounded, cancellable attempts.

## v0.62.1 Workspace navigation fixes

- Keep the MIT licensing label and GitHub link at the bottom of the desktop sidebar on all workspace pages. At short heights, scroll the sidebar content above the footer.
- Keep Environment with the other sidebar links and expose it in the Create page header on narrow screens.

## v0.62.0 Local environment workspace

- List versions and resolved paths for the local executables StackForge can use, grouped by workspace tools, development toolchains, and database clients.
- Show missing tools, unmet minimum versions, failed probes and unreadable versions as distinct results. Search, filter, copy paths, and recheck in either interface language.
- Share minimum versions with creation preflight. Docker Engine readiness, account access, and project-specific wrappers stay with the workflows that use them.

## v0.61.0 Workspace dashboard

- Show running projects, ready services, database configurations to review and active tasks in a single read-only view.
- Open a verified local service or follow a record to its existing project, database or task view.
- Reuse saved database discovery and connection records. Reads perform no Docker or database probes and show unavailable data separately from zero counts.

## v0.60.1 Windows npm process cancellation

- Assign each cancellable npm invocation to a Windows job before the command starts, covering descendants created during cancellation.
- Retain stdout, stderr, arguments and npm exit codes on completion. Cancel by job identity so parallel invocations continue independently.
- Exercise actual Windows npm commands at startup and during nested process creation.

## v0.60.0 Cross-project Tasks workspace

- Show active creation, publishing retries, dependency installation, project checks and applicable database operations in one view.
- Filter up to 50 recent outcomes by project, action and status. Link to the selected project or creation task for details.
- Cancel an eligible running attempt through its owning workflow. A stale attempt ID cannot cancel a replacement task.

## v0.59.0 Project activity history

- Show up to 50 recent dependency installation, build, test, lint and database operation outcomes for the selected project.
- Retain new outcomes across restarts and include existing database audit entries when they fall within the recent activity window.
- Display action, outcome and local completion time in English and Chinese. Reuse the operation panels for live logs.

## v0.58.0 Drizzle SQLite table rebuilds and Turso preview

- Review a single pending SQLite file with Drizzle's generated table rebuild, compare copied row counts, and check foreign keys before committing the schema and history together.
- Preview migration files from static Turso configurations on import and clone. The preview uses the local journal or folder and leaves database history unverified.
- Exercise the original SQLite rebuild from `elizaos.github.io` and eleven original Turso migration files from `peerly`.

## v0.57.0 Flyway compiled Java migrations and callbacks

- Review versioned Flyway classes and Java callbacks from an explicitly selected Maven or Gradle classes directory.
- Stage the approved classes for the pinned Flyway runtime and show SQL callback files in the plan.
- Verify recorded JDBC history and the resulting database objects with the original `alist-tvbox` migration.

## v0.56.0 Liquibase execution filters

- Preview context and label selections with the pinned tool and verify the exact recorded changesets, including non-prefix histories.
- Support reviewed XML preconditions that test read-only catalog state and literal properties in supported XML attributes.
- Exercise the original Liquibase context and label fixture on project PostgreSQL.

## v0.55.0 Alembic nontransactional revisions

- Review revisions containing Alembic autocommit blocks and require backup confirmation.
- Execute on an isolated project PostgreSQL connection with per-revision transactions and a session advisory lock.
- Block retries after possible partial commits until recovery, and verify concurrent index creation and archive recovery.

## v0.54.0 Alembic locked Python dependencies

- Show reviewed Python packages and exact versions in the migration plan. Bind approval to the lock file bytes.
- Install hash-verified PyPI wheels in a temporary, credential-free worker and use an internal Docker network for execution.
- Apply and roll back the original Invenio Records migration that imports SQLAlchemy-Utils.

## v0.53.0 Alembic cross-branch dependencies

- Plan literal `depends_on` dependencies with the pinned Alembic runtime using an offline graph and show the effective history heads.
- Verify the reviewed set and dependency order during apply and downgrade, then verify the version table before commit.
- Exercise the original Invenio DB and Invenio Records revisions against disposable PostgreSQL.

## v0.52.0 Drizzle SQLite migration support

- Inspect legacy journal and v1 folder history for SQLite files resolved inside the project.
- Review and apply a supported batch in one transaction, or create a missing target after the staged migration succeeds.
- Verified the original eight migrations from electron-db and the Drizzle team's upstream v1 SQLite fixture.
- v0.52.1 fixes migration preview on Windows when Node.js 22.12 provides the volume identifier only through an open file handle.

## v0.51.0 Drizzle MySQL migration support

- Detect static MySQL configurations and preview legacy journal and v1 folder migrations. Compare timestamps or folder names and hashes against MySQL history.
- Review and apply supported SQL to a verified project-owned MySQL 8.4 database. Invalidate approval if files, history, ownership, or the database changes.
- Keep interrupted runs visible and block automatic retry. Use the existing MySQL archive workflow for recovery to an empty database.

## v0.50.0 Migration runtime coverage

- Added EF Core SQL Server SQL export review, transactional application and downgrade on a verified project-owned SQL Server 2022 instance.
- Added Drizzle v1 folder-based PostgreSQL history, apply and rollback alongside the legacy journal layout.
- Staged declared local Liquibase SQL and CSV inputs, with file content bound to approval.
- Added reviewed Flyway SQL locations from supported Maven profiles and literal Gradle configuration.
- Added optional connection-aware Alembic environments with explicitly selected local Python modules.

## v0.49.0 Drizzle transactional schema changes and rollback

- [x] Review and apply common changes including rename, drop, type changes and data updates on a verified project PostgreSQL database.
- [x] Review an explicit rollback SQL file and select a prior journal revision. Tie the approval to file content and the exact target and history.
- [x] Check the expected history before commit. Verify failed scripts leave schema and history intact and that rolled-back revisions can be replayed.
- [x] In v0.49.1, expose cancellation and verify that cancelling a running rollback closes its PostgreSQL session and preserves schema and history.

## v0.48.1 Liquibase rollback by tag

- [x] List unique recorded tags in the history panel and preview the selected tag on project PostgreSQL and MySQL.
- [x] Show the exact rollback range and verify the retained history for both manually tagged rows and changelog tag changesets.
- [x] Exercise missing and ambiguous tags, read-only preview, native rollback and bilingual controls.

## v0.48.0 Flyway and Liquibase on project MySQL

- [x] Apply reviewed Flyway migrations on the project's MySQL 8.4 database, including the conventional Spring Boot location.
- [x] Apply and roll back supported Liquibase changelogs with read-only rollback previews.
- [x] Invalidate approval on database replacement or intervening MySQL writes. Verify migration history and surface the possibility of partially committed MySQL DDL.
- [x] Exercise source discovery and original upstream changes on real MySQL, plus stale approval, shared targets, failure, cancellation and bilingual controls.

## v0.47.0 Structured Liquibase changelogs

- [x] Stage supported XML, YAML and JSON resources with local includes, preserving the resource paths used by Liquibase history.
- [x] Apply the public Spring Boot Liquibase example's YAML and included SQL on a disposable PostgreSQL database.
- [x] Generate native rollback SQL for a reviewed structured changeset range and recheck the exact preview before writing.
- [x] In v0.47.1, reject encoded variable expressions and prove that changing an included changelog invalidates its approval. Verify physical tables and history through rollback.

## v0.46.1 Migration ranges

- [x] Preview and confirm rollback of a selected number of recently applied changesets. Require an explicit rollback statement for each changeset, bind the count to the approval and recheck the resulting history.
- [x] Apply versioned Flyway SQL up to a selected revision. Keep later versions pending and verify PostgreSQL rejects incompatible upstream seed SQL without marking the failed group as applied.

## v0.46.0 Alembic, EF Core, and public repository tests

- [x] Apply Alembic revisions and downgrade to a reviewed target on project-owned PostgreSQL. Use a staged environment with the approved revision files and verify history inside the database transaction.
- [x] Preview and run EF Core PostgreSQL SQL exports for the selected `DbContext` and migration range. Roll back the transaction if the script does not produce the expected history.
- [x] Run supported Flyway SQL selected by literal Spring Boot properties on project-owned PostgreSQL.
- [x] Add a reproducible [test matrix](MIGRATION-TEST-CASES.md) with fixed upstream commits plus live database and bilingual cases.

## v0.45.0 Native Flyway and Liquibase execution

- [x] Prepare and execute a Flyway Community plan for supported standalone versioned and repeatable SQL.
- [x] Apply supported standalone Liquibase formatted SQL and roll back the last recorded changeset when it declares explicit rollback SQL.
- [x] Limit native writes to the verified project-owned PostgreSQL container. Pin the tool image, review the source files and range, bind the plan to the database identity and history, and verify the expected history after execution.
- [x] Offer verified PostgreSQL archives from the project database controls. Restore only to a verified empty target. This provides database recovery for tools and editions without native rollback.

## v0.43.0 Liquibase changelog preview

- [x] Discover service-local roots from Liquibase properties, Maven, Spring Boot settings and standard resource layouts. Keep declared profiles separate.
- [x] Read changeset declarations from XML, YAML, JSON and formatted SQL. Follow supported local includes in order and report repeated identities, cycles and incomplete references.
- [x] Verify the [Spring Boot Liquibase sample](https://github.com/h3yzack/springboot3-liquibase-example), the [JHipster sample](https://github.com/jhipster/jhipster-sample-app) and the bilingual Projects panel. The preview reports source evidence and leaves database history unverified.

## v0.42.0 Flyway SQL source preview

- [x] Discover standard local SQL locations for Flyway CLI configuration, Spring Boot, and Maven and Gradle plugins, including separately declared Maven profile configuration files.
- [x] List versioned, repeatable, baseline, and undo SQL migration files. Compare numeric versions and report duplicate, unresolved, or incomplete results in English and Chinese.
- [x] Verify the [Spring Boot sample](https://github.com/nanotaboada/java.samples.spring.boot), the [Maven profile sample](https://github.com/BootcampToProd/flyway-with-spring-boot-maven), and the Projects panel. The preview covers local files. Database history comparison and migration execution are separate adapter work.

## v0.41.0 EF Core PostgreSQL history verification

- [x] Select a verified migration group and a project-owned PostgreSQL instance or a detected direct loopback connection.
- [x] Compare the declared migration IDs with the default EF Core history table or a user-specified schema and table in a read-only transaction. Report applied and pending migrations, missing tables, conflicting history, and access errors.
- [x] Exercise the workflow with the development PostgreSQL integration fixture, separate .NET project layouts, and the bilingual Projects panel.

## v0.40.0 EF Core source preview

- [x] Discover migration declarations by `.csproj`, `DbContext`, and migration attributes, including separate .NET projects and custom source layouts.
- [x] Pair generated partial classes and support literal compile links within the repository. Mark incomplete, duplicate, or ambiguous declarations for review.
- [x] Verify the [public .NET eShop sample](https://github.com/dotnet/eShop), independent multi-project fixtures, and the bilingual Projects panel.

## v0.38.0 Alembic PostgreSQL history checks

- [x] Select a project-owned PostgreSQL container or a saved direct loopback PostgreSQL URL and inspect `public.alembic_version` in a read-only transaction.
- [x] Match recorded revisions and their ancestors against local files. Show revision coverage, missing or conflicting history, unsupported history tables, and permission or connection errors in English and Chinese.
- [x] Exercise empty, branched, current, conflicting, restricted, stopped, and replaced targets with PostgreSQL integration tests.

## v0.37.0 Alembic revision preview

- [x] Find standard `alembic.ini` files in imported and cloned service directories, including nested backends.
- [x] List local revision files and their declared heads from static file reads. Report missing files, unsupported layouts, and ambiguous graphs.
- [x] Verify the [FastAPI Full Stack Template](https://github.com/fastapi/full-stack-fastapi-template), branch and merge fixtures, and the Projects panel in English and Chinese.

## v0.35.0 Drizzle PostgreSQL migration preview

- [x] Recognize a static Drizzle Kit configuration and its saved PostgreSQL URL variable. Check the target through a native client or the verified project container.
- [x] Compare PostgreSQL journal v7 SQL checksums and timestamps against migration history. Show applied, pending, and unverified files without running project code.
- [x] Validate a real clone of the [Next.js SaaS Starter](https://github.com/nextjs/saas-starter), plus missing URLs, conflicting settings, applied history, and changed files. Verify the Projects panel in English and Chinese.

## v0.34.0 project-scoped PostgreSQL

- [x] Preview and confirm one PostgreSQL instance per verified external import or clone. Use a dedicated, verified Docker container and volume with a loopback port.
- [x] Start, stop, and inspect its readiness. Write a selected missing or placeholder connection variable through the existing environment-file safety checks.
- [x] Preserve data on stop and verify exact-target confirmation, ownership, and shared use before removing resources. `npm run test:development-postgres` covers real Docker and replaced containers and volumes. `npm run test:browser` covers the guide, preview, and localization.

## v0.33.0 startup preflight

- [x] Add read-only checks for folder identity, saved startup and working directories, recognizable tools, declared ports, and discovered database configuration. Report individual results as passed, needs attention, or unverified.
- [x] Link checks to the existing startup, dependency, and database controls, including the PostgreSQL guide for missing or placeholder Prisma URLs. Use the existing Start project workflow after checking.
- [x] Verify a Game Portal-style Prisma project with a missing URL, a project with separate frontend and backend folders, and a ready project that opens its running service. `npm run test:browser` exercises each scenario in English and Chinese.

## Development database setup and FastAPI acceptance cases

- A service with a MySQL provider or a supported SQLAlchemy `mysql+pymysql://` setting gets MySQL guidance. A database driver dependency alone calls for user confirmation. Distinct services can select distinct engines. Conflicting settings in one service require resolution before a creation plan is issued.
- A matching saved connection or manageable Compose service offers its existing action. A creation preview identifies the target service, engine, version, endpoint, volume, and proposed configuration edit. The server rejects a changed or mismatched plan. Existing dedicated instances show management controls based on their recorded engine and verified ownership.
- A FastAPI clone with `from fastapi import Depends, FastAPI` and `app = FastAPI(...)` in `app/main.py` offers `app.main:app` from the repository root. A clone with an initialized `backend_app` in `backend/src/main.py` offers `src.main:backend_app` from `backend/`.
- Startup suggestions use static project evidence and expose ambiguous targets for manual review. Validate both FastAPI layouts through import and clone, including the rendered command and working directory.
- Include independently named ASGI entry points, deep Python package layouts, and environment variables with arbitrary supported names in regression coverage. Run `npm run test:development-mysql` against the official image to verify lifecycle, projected settings, and the archive workflow.
