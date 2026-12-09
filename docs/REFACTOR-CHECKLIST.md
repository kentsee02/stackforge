# StackForge architecture refactor checklist

The [StackForge Architecture & Modular Design Specification](../ARCHITECTURE.md) defines product boundaries and acceptance criteria. Use the [v0.32.0 baseline](PRODUCT-BASELINE-v0.32.0.md) for compatibility requirements and the [code map](CODE-MAP.md) for current implementation paths.

This checklist records the v0.32.0 refactor. The [Release 1.0 maintenance backlog](PRODUCT-BACKLOG.md#release-10-maintenance) tracks later work.

## P0 — Baseline, project identity, and removal

- [x] Record the creation, import, clone, startup, database, and removal capabilities and persisted formats from v0.32.0. See the [product baseline](PRODUCT-BASELINE-v0.32.0.md).
- [x] Route import and clone through the same registration path. Keep verified relocation with the registry and verify clone and filesystem identity before recycling. See the [registry](../src/projects/project-registry.mjs), [clone workflow](../src/projects/project-clone.mjs), and [folder checks](../src/workspace/project-folder.mjs).
- [x] Give registration removal and verified recycling one project workflow. Preserve exact-name confirmation, folder identity checks, saved binding cleanup, and independent Docker volume deletion. See [project removal](../src/projects/project-removal.mjs) and [lifecycle and replacement-folder tests](../test/projects/project-runtime.test.mjs).
- [x] Hold the same project lock during registration removal and credential cleanup. A failed vault cleanup leaves registration available for retry and releases the lock. See the [concurrent removal regression](../test/database/database-p2.test.mjs).

## P1 — Transport, database, and execution boundaries

- [x] Keep request authorization and server composition in the HTTP entry point. Route project and generation requests through their adapters and coordinate operations in the owning workflow. See the [HTTP entry point](../src/http/server.mjs), [project workflows](../src/projects/project-workflows.mjs), and [generation routes](../src/http/generation-routes.mjs).
- [x] Keep binding, target, backup, and restore decisions in the database workflow. Separate Compose lifecycle operations from the HTTP paths for JSON and archive streaming. See [database workflows](../src/database/workflows.mjs), [Compose lifecycle](../src/database/docker/project-database.mjs), and [archive transport](../src/http/database-archive-routes.mjs).
- [x] Share process shutdown and streaming secret redaction across callers. Keep creation jobs, project services, and finite operations under their respective owners. See [process helpers](../src/platform/process.mjs) and [redaction](../src/platform/log-redaction.mjs).
- [x] Move the shared loopback port probe and command diagnostics to [ports](../src/platform/ports.mjs) and [project diagnostics](../src/platform/project-diagnostics.mjs), retaining the same probe and response keys.
- [x] Check static source dependencies for cycles and enforce the HTTP and platform dependency boundaries through [npm run check](../scripts/check-architecture.mjs).

## P2 — Page modules, documentation, and verification

- [x] Split Projects startup, dependencies, Git and checks, and database panel code around the real workflows. Preserve both web entry points and both languages. See the [project page](../public/projects/page.js) and [browser workflow](../scripts/integration/browser.mjs).
- [x] Keep the specification at the repository root and give the current implementation map a distinct filename. Update documentation links and record acceptance here.
- [x] Run the static checks and automated test suite. Exercise localized project workflow panels and exact-name registration removal in the browser.
- [x] Run the PostgreSQL and MySQL integration and the guided Prisma setup, including large archive transfer.
- [x] Run the three representative generated stacks through installation, startup, health, and database checks.

## Verification on Windows

Local verification used Node.js 24.16.0, Docker Desktop, and Microsoft Edge.

- `npm run check` passed. Fixture checks verified rejection of an indirect cycle, a reverse HTTP dependency, and an application import from a platform helper.
- `npm test` passed all 96 tests. The new regression exercised concurrent writes during registration removal, cleanup failure and retry, and preservation of the project directory.
- `npm run test:browser` passed with Edge. It exercised English and Chinese switching, startup and dependency suggestions, saved checks, Git status, PostgreSQL setup, and exact-name registration removal.
- `npm run test:database-integration` passed with real PostgreSQL and MySQL servers and two-service Compose fixtures. `npm run test:prisma-integration -- --large` passed with database setup, Prisma migration, and a PostgreSQL archive exceeding 64 MiB.
- `npm run test:integration` passed for Vue + Express + PostgreSQL, React + Spring Boot + MySQL, and React + NestJS + PostgreSQL. The runs verified builds, backend health, and database queries through the frontend proxy. The NestJS case also verified reconnection after restarting its database. Local run ID 20261116095706-0c5124.

The v0.32.0 CI results remain recorded in the [product baseline](PRODUCT-BASELINE-v0.32.0.md#compatibility-and-regression-checks).

Product candidates in the specification, including a dashboard and global tasks view, require their own scope and acceptance criteria.

## v0.84.0 P0–P1 Hardening

- [x] Eliminate `src/` -> `public/` imports by moving `workspaceLabels` to [workspace-labels.mjs](../src/contracts/workspace-labels.mjs) and enforcing the server/client and platform boundaries in [check-architecture.mjs](../scripts/check-architecture.mjs).
- [x] Validate write tokens with `crypto.timingSafeEqual` in [router.mjs](../src/http/router.mjs) and expand secret redaction (API keys, private keys, `Authorization` headers, `Bearer` tokens, HTTP credentials URLs) in [log-redaction.mjs](../src/platform/log-redaction.mjs).
- [x] Decompose `discovery.mjs`, `development-database.mjs`, and `native-sql-migrations.mjs` into focused modules (`src/database/discovery/`, [development-engines.mjs](../src/database/docker/development-engines.mjs), and `native-sql-{source,history}.mjs`) while preserving existing exports and behavior.
- [x] Add `oxlint` (`npm run lint`), cover all `public/**/*.js` scripts via [tsconfig.public.json](../tsconfig.public.json), and expand [tsconfig.strict.json](../tsconfig.strict.json) to 26 strict modules.

## v0.84.0 P2 Caching, Structured i18n, and Dialog Decoupling

- [x] Cache allowlisted static assets in memory with SHA-256 `ETag` / `If-None-Match` (`304`) revalidation and immutable font headers in [assets.mjs](../src/http/assets.mjs), cache imported Compose detection with directory stat + compose-file verification in [imported-database.mjs](../src/database/docker/imported-database.mjs), and use adaptive polling in [projects/page.js](../public/projects/page.js).
- [x] Introduce structured API error contracts in [api-errors.mjs](../src/contracts/api-errors.mjs) paired with [message-codes.js](../public/shared/message-codes.js), and load [messages.js](../public/shared/messages.js) lazily on demand in [i18n.js](../public/shared/i18n.js) so default English page loads avoid fetching the full 175 KB translation catalog.
- [x] Extract the nine modal `<dialog>` templates out of [projects/index.html](../public/projects/index.html) into lazy module-owned templates in [dialogs.js](../public/projects/dialogs.js) while preserving DOM IDs, keyboard focus, and live English/Chinese switching.

## v0.84.0 1.0 Engineering Closure and Polish

- [x] Capture combined stderr, verify read-back, and roll back orphan entries on macOS Keychain save failures in [vault.mjs](../src/database/security/vault.mjs) with full `npm test` plus an isolated `macos-15` integration test ([macos-keychain.mjs](../scripts/integration/macos-keychain.mjs) and [ci.yml](../.github/workflows/ci.yml)), close idle keep-alive sockets immediately inside `dispose()` in [launcher.mjs](../scripts/launcher.mjs), and filter normal client aborts from unhandled 500 error logs in [router.mjs](../src/http/router.mjs).
- [x] Replace serial child-process `node --check` spawns with in-process AST syntax checks in [check-syntax.mjs](../scripts/check-syntax.mjs), parallelize `tsc` runs in [check-types.mjs](../scripts/check-types.mjs), and prune terminal jobs past 100 retained entries on startup while protecting running and active non-hidden project records in [job-store.mjs](../src/generation/job-store.mjs) and [jobs.mjs](../src/generation/jobs.mjs).
- [x] Bypass in-memory asset caching when `STACKFORGE_DEV=1` in [assets.mjs](../src/http/assets.mjs), lock [dialogs.js](../public/projects/dialogs.js) to private allowlisted templates, synchronize deferred Chinese catalog loads with `stackforge:i18n-ready` across [i18n.js](../public/shared/i18n.js) and [tasks/page.js](../public/tasks/page.js), migrate the remaining UI concatenation to `LOCATION_SAVE_FAILED` + nested error formatting via [i18n.js](../public/shared/i18n.js) / [create/page.js](../public/create/page.js), split `public/create/` into [page.js](../public/create/page.js), [preview.js](../public/create/preview.js), [templates.js](../public/create/templates.js), and [task-runner.js](../public/create/task-runner.js), and expand [tsconfig.strict.json](../tsconfig.strict.json) to 33 strict modules.
- [x] Cache compiled Windows npm supervisor helpers by source SHA-256 in [windows-npm.mjs](../src/platform/windows-npm.mjs), harden generated Express shutdown and `scripts/dev.mjs` child termination/POSIX `SIGKILL` escalation in [templates.mjs](../src/generation/templates.mjs), canonicalize macOS temp-directory symlinks across affected test fixtures, bump version to `0.84.0`, and synchronize [delivery history](PRODUCT-DELIVERY-HISTORY.md).
