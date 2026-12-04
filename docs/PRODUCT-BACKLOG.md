# StackForge product backlog

The [architecture specification](../ARCHITECTURE.md) defines the product boundaries. See the [delivery history](PRODUCT-DELIVERY-HISTORY.md) for completed releases and the [migration test matrix](MIGRATION-TEST-CASES.md) for executable cases and coverage limits.

## Current priority

Project-owned native PostgreSQL and MySQL shipped in v0.69.0–v0.69.2. Drizzle dialect verification shipped in v0.70.0. The v0.71.0 Neon lifecycle preview needs real-provider acceptance.

### Open migration work

- **Flyway licensed Undo (deferred).** StackForge can list `U` migration files. Flyway Community uses verified backup recovery. Resume native Undo work when an authorized Flyway Teams or Enterprise license and a matching versioned migration and undo pair are available.

### Acceptance criteria when Flyway Undo resumes

- [ ] Review the undo source, licensed runtime, exact rollback range and verified database before approval. Reject shared or replaced targets and stale plans.
- [ ] Verify the resulting schema and retained history on a disposable project database. Cover failure, cancellation and backup recovery where the engine can commit partial changes.
- [ ] Document the pinned fixture, supported engines and runtime limits. Verify the preview and confirmation in both interface languages.

## Product candidates in priority order

1. **Cloud database lifecycle.** Neon PostgreSQL preview covers creation, organization authentication, saving eligible TLS connection settings, start, suspend and deletion. Complete the [manual Neon acceptance run](CLOUD-DATABASE-TEST-CASES.md#live-provider-acceptance) with a dedicated test organization. Approve a disposable project creation and permanent deletion, confirm successful cleanup, and record the run before closing the candidate.

### Provider-specific verification

- **Turso Cloud.** The Drizzle integration verifies authenticated libSQL and recovery of a disposable store. Live cloud role scopes, provider-managed restore, and immutable resource identity require a designated Turso organization and test database.
- **SingleStore Enterprise.** The Dev Image verifies logical export and recovery. Distributed backup and restore require an Enterprise license and an authorized test cluster.

### Deferred external SQL Server recovery

- **Native.** Resume with a disposable native SQL Server instance and an explicitly designated backup directory. Verify the SQL Server service account and StackForge's file permissions separately. Validate integrated and SQL authentication, artifact identity, an isolated restore, and new-catalog recovery on each supported OS.
- **Remote.** Resume with a disposable SQL Server reachable by DNS with a trusted certificate and delegated backup storage. Verify hostname matching, credential scope, artifact access from both server and client, and exact target identity. Evaluate Azure SQL Managed Instance and Azure SQL Database separately.

## Completed foundations

Startup preflight, service-level engine selection, project-owned PostgreSQL and MySQL, and FastAPI entry point discovery shipped in v0.33.0–v0.39.0. The delivery history retains their release details and regression cases.
