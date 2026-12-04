# StackForge product backlog

The [architecture specification](../ARCHITECTURE.md) defines the product boundaries. See the [delivery history](PRODUCT-DELIVERY-HISTORY.md) for completed releases and the [migration test matrix](MIGRATION-TEST-CASES.md) for executable cases and coverage limits.

## Current priority

The four prioritized product candidates have completed acceptance. The Neon PostgreSQL lifecycle passed on a live Free organization in AWS Singapore and shipped the compatibility fix in v0.71.1. Remaining work starts with the free options below. [Delivery history](PRODUCT-DELIVERY-HISTORY.md)

## Remaining work without paid services

1. **Turso Cloud Free.** Verify database-scoped read access, immutable target identity, and point-in-time recovery to a fresh database in a designated test organization. The current Drizzle integration verifies authenticated libSQL and recovery of a disposable local store. [Turso point-in-time recovery](https://docs.turso.tech/features/point-in-time-recovery)
2. **Native external SQL Server recovery.** Use a disposable SQL Server Developer instance and a designated private backup directory. Verify service and client file permissions separately, test integrated and SQL authentication, and verify an isolated restore to a fresh catalog on each supported OS. [SQL Server Developer](https://www.microsoft.com/en-us/sql-server/sql-server-downloads)
3. **Self-managed remote SQL Server recovery.** Use existing isolated infrastructure when available. Verify DNS and trusted TLS, login scope, backup artifact access from the server and client, and exact artifact and catalog identity. [External SQL Server recovery](../ARCHITECTURE.md#external-sql-server-recovery)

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

Startup preflight, service-level engine selection, project-owned PostgreSQL and MySQL, and FastAPI entry point discovery shipped in v0.33.0–v0.39.0. The delivery history retains their release details and regression cases.
