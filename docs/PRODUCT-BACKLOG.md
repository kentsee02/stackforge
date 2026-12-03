# StackForge product backlog

The [architecture specification](../ARCHITECTURE.md) defines the product boundaries. See the [delivery history](PRODUCT-DELIVERY-HISTORY.md) for completed releases and the [migration test matrix](MIGRATION-TEST-CASES.md) for executable cases and coverage limits.

## Current priority

The native and remote SQL Server recovery assessment is complete in v0.67.1. The [architecture records the provider-specific requirements](../ARCHITECTURE.md#external-sql-server-recovery). Deferred task scheduling is next. Each delivered milestone includes operating documentation, coverage notes, and a versioned Git commit.

### Open migration work

- **Flyway licensed Undo (deferred).** StackForge can list `U` migration files. Flyway Community uses verified backup recovery. Resume native Undo work when an authorized Flyway Teams or Enterprise license and a matching versioned migration and undo pair are available.

### Acceptance criteria when Flyway Undo resumes

- [ ] Review the undo source, licensed runtime, exact rollback range and verified database before approval. Reject shared or replaced targets and stale plans.
- [ ] Verify the resulting schema and retained history on a disposable project database. Cover failure, cancellation and backup recovery where the engine can commit partial changes.
- [ ] Document the pinned fixture, supported engines and runtime limits. Verify the preview and confirmation in both interface languages.

## Product candidates in priority order

1. **Deferred task scheduling.** Evaluate explicit scheduling, persistent waiting jobs, and revalidation of approvals and project identity at dispatch time.
2. **Native PostgreSQL and MySQL provisioning.** Evaluate setup on supported operating systems using their service and permissions model.
3. **Additional Drizzle dialects.** Extend Turso source preview after validating provider authentication, target identity, history verification and recovery. Validate CockroachDB, SingleStore and SQL Server against their own dialects.
4. **Cloud database lifecycle.** Evaluate provider-specific creation, lifecycle and deletion with separate provider permissions.

### Deferred external SQL Server recovery

- **Native.** Resume with a disposable native SQL Server instance and an explicitly designated backup directory. Verify the SQL Server service account and StackForge's file permissions separately. Validate integrated and SQL authentication, artifact identity, an isolated restore, and new-catalog recovery on each supported OS.
- **Remote.** Resume with a disposable SQL Server reachable by DNS with a trusted certificate and delegated backup storage. Verify hostname matching, credential scope, artifact access from both server and client, and exact target identity. Evaluate Azure SQL Managed Instance and Azure SQL Database separately.

## Completed foundations

Startup preflight, service-level engine selection, project-owned PostgreSQL and MySQL, and FastAPI entry point discovery shipped in v0.33.0–v0.39.0. The delivery history retains their release details and regression cases.
