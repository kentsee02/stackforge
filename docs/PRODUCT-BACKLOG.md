# StackForge product backlog

The [architecture specification](../ARCHITECTURE.md) defines the product boundaries. See the [delivery history](PRODUCT-DELIVERY-HISTORY.md) for completed releases and the [migration test matrix](MIGRATION-TEST-CASES.md) for executable cases and coverage limits.

## Release 1.0 maintenance

Fix defects and improve maintainability within the [release boundary](../ARCHITECTURE.md#14-release-10-boundary).

- [x] **P0.** Bound slow backup uploads, protect HTTP error responses, verify Windows Maven wrapper execution, and add clean-up and formatting rules.
- [x] **P1.** Check core JSDoc contracts with `npm run check`, declare request handling and locks at the route, and enforce the Projects and Database dependency boundary. [Code map](CODE-MAP.md)
- [x] **P2.** Share the browser API client and workspace layout. Split database workflows and project controls by responsibility, with one owner for operation locks and task state. [Code map](CODE-MAP.md)
- [x] **P3.** Enforce full `src/` `checkJs: true` and strict core contract checks, extract shared `src/workspace/` and `src/contracts/` modules to eliminate `database/` to `projects/` imports, enforce English source keys with `check-localization.mjs`, add Prettier format gating, and broaden `work/` artifact cleanup. [Code map](CODE-MAP.md)

## Current priority

1. [x] **Prepare a freshly cloned StackForge project.** Preview missing local configuration and port conflicts, create a missing Git-ignored environment file with fresh local credentials, and install, start, and verify the project. The acceptance case checks a fresh clone, stale approval, a port conflict, and reuse of existing configuration. [Clone preparation acceptance](CREATED-STACK-TESTS.md#clone-preparation)
2. [x] **Add backup and restore for generated SQL Server Compose databases.** Verify the project, container, dedicated volume, and SQL Server catalog before backup or restore. The acceptance case recovers real data and rejects shared volumes and replaced catalogs. [Generated stack acceptance](CREATED-STACK-TESTS.md#sql-server)
3. [x] **Add an opt-in CRUD starter.** The Vue, Express, and SQLite task-list starter supports listing, creation, editing, completion, and deletion. API and browser tests verify persistence after a restart. [Task-list acceptance](CREATED-STACK-TESTS.md#task-list-starter)

## AI product candidates

- [x] **Explain project failures.** Use the reviewed, redacted diagnostic report with an optional Ollama model and link to relevant workspace panels.
- [x] **Suggest a stack from a brief.** Offer compatible choices from the live creation catalog and fill the form after the user chooses one.
- [x] **Draft configuration for imported projects.** Explain detected startup candidates and let users add them to the editable startup draft. [Local AI acceptance](LOCAL-AI.md#verification)

## Completed free-service and self-managed acceptance

The Neon PostgreSQL lifecycle passed on a live Free organization in AWS Singapore and shipped the compatibility fix in v0.71.1. Turso Cloud Free verification passed in v0.71.2, including group-scoped access, database identity, Peerly migration history, point-in-time recovery, and cleanup. Native Windows and self-managed remote SQL Server 2022 recovery passed in v0.72.0 and v0.73.0. [Delivery history](PRODUCT-DELIVERY-HISTORY.md) · [Remote SQL Server recovery cases](REMOTE-SQL-SERVER-RECOVERY-TEST-CASES.md)

## Completed release and support improvements

- [x] Verify a workspace upgrade and rollback using released sources, preserved startup settings, and a real database binding. [Upgrade acceptance](WORKSPACE-UPGRADE.md)
- [x] Make clean ZIP startup on Windows, macOS and Linux a gate for release drafts. [Release workflow](RELEASING.md)
- [x] Preview and export a diagnostic report for installation or startup failures. [Report acceptance](DIAGNOSTIC-REPORT.md)

## Deferred work with paid prerequisites

- **Flyway licensed Undo.** StackForge can list `U` migration files. Flyway Community uses verified backup recovery. Native Undo requires a Teams or Enterprise license and a matching versioned migration and undo pair. [Flyway Undo](https://documentation.red-gate.com/flyway/reference/commands/undo)
- **SingleStore Enterprise distributed backup and restore.** The existing Dev Image tests cover logical export and recovery. Distributed recovery requires an Enterprise license and an authorized cluster. [SingleStore editions and licenses](https://docs.singlestore.com/db/v9.0/user-and-cluster-administration/maintain-your-cluster/setting-or-replacing-a-license/)
- **Turso deleted database recovery.** Recovering a deleted database requires a paid plan and an authorized test organization. [Turso deleted database recovery](https://docs.turso.tech/api-reference/databases/restore)
- **Managed SQL Server recovery that needs paid infrastructure.** Evaluate Azure SQL Managed Instance and Azure SQL Database separately from self-managed SQL Server.

### Acceptance criteria when Flyway Undo resumes

- [ ] Review the undo source, licensed runtime, exact rollback range and verified database before approval. Reject shared or replaced targets and stale plans.
- [ ] Verify the resulting schema and retained history on a disposable project database. Cover failure, cancellation and backup recovery where the engine can commit partial changes.
- [ ] Document the pinned fixture, supported engines and runtime limits. Verify the preview and confirmation in both interface languages.

## Completed foundations

As of v0.77.0, all five project generators support PostgreSQL, MySQL, SQL Server, SQLite, and no database. [Acceptance cases](CREATED-STACK-TESTS.md)

Startup preflight, service-level engine selection, project-owned PostgreSQL and MySQL, and FastAPI entry point discovery shipped in v0.33.0–v0.39.0. The delivery history retains their release details and regression cases.
