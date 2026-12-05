# StackForge product backlog

The [architecture specification](../ARCHITECTURE.md) defines the product boundaries. See the [delivery history](PRODUCT-DELIVERY-HISTORY.md) for completed releases and the [migration test matrix](MIGRATION-TEST-CASES.md) for executable cases and coverage limits.

## Current priority

1. [x] **Prepare a freshly cloned StackForge project.** Preview missing local configuration and port conflicts, create a missing Git-ignored environment file with fresh local credentials, and install, start, and verify the project. The acceptance case checks a fresh clone, stale approval, a port conflict, and reuse of existing configuration. [Clone preparation acceptance](CREATED-STACK-TESTS.md#clone-preparation)
2. [ ] **Add backup and restore for generated SQL Server Compose databases.** Verify the project, container, dedicated volume, and SQL Server catalog before backup or restore. Reuse isolated archive verification, preview the exact empty restore target, and recheck ownership before writing. Test real data recovery and rejection of shared or replaced targets with disposable local containers. [Generated stack acceptance](CREATED-STACK-TESTS.md)
3. [ ] **Add an opt-in CRUD starter.** Let users choose a task-list starter with listing, creation, editing, and deletion. Verify data persists after a restart and add API and browser tests for one end-to-end combination before expanding coverage.

## AI product candidates

- [ ] **Explain project failures.** Use the existing redacted diagnostic report to explain affected services, evidence, and open questions in the workspace language. Link to existing remediation panels. Preview the diagnostic summary before analysis and evaluate an optional local model first. [Diagnostic report](DIAGNOSTIC-REPORT.md)
- [ ] **Suggest a stack from a brief.** Recommend choices from the live creation catalog and explain their prerequisites. Fill the creation form once the user chooses an option.
- [ ] **Draft configuration for imported projects.** Explain ambiguous startup candidates using detected directories, commands, and ports. Show the evidence and let users edit and review the draft before saving.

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
