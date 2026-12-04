# Neon PostgreSQL lifecycle acceptance

StackForge uses the [Neon v2 API](https://github.com/neondatabase/neon-api-python/blob/main/v2.json) and an [organization API key](https://neon.com/docs/manage/orgs-api). The supported target is a dedicated PostgreSQL 17 database in a Neon AWS region. The compute requests 0.25 CU and uses Neon's default autosuspend policy. Neon may resume it when a client reconnects. Confirm the organization's plan and intended usage in Neon before creating a project.

Use the normal launcher to reuse the workspace's StackForge server. Keep the registered project folder available until provider cleanup is confirmed.

## Automated coverage

- **CLOUD-01 detection.** The pinned [Next.js SaaS Starter](https://github.com/nextjs/saas-starter/tree/6e33e58b1e553a41fe22e6b941a7229a002de361) detects its root PostgreSQL service and Git-ignored `POSTGRES_URL`. Run `npm run test:cloud-neon -- --fixture-only` to fetch and check those source files. The test does not install dependencies or run project code.
- **CLOUD-02 approval and secrets.** Import a Prisma service in a nested directory through the real local StackForge HTTP API. Simulate Neon API responses and verify CSRF validation, rejected keys, provider permission denial, stale plans, explicit usage approval, exact catalog confirmation, and concurrent create rejection. Capture responses, registry and operation logs to check that secrets stay private.
- **CLOUD-03 ownership and recovery.** Simulate a lost creation response and restart StackForge. Recover the original provider ID using the recorded organization and generated name. Reject a same-name project created outside the API. Require matching recorded IDs for subsequent actions and prevent project removal until verified cloud cleanup.
- **CLOUD-04 connection and lifecycle.** Save an eligible connection to the service's `.env` and reject a different provider hostname or an already configured variable. Use the registered endpoint for start and suspend. Block suspension from a shared pooled connection and block deletion if branches are paginated, extra databases are found, the catalog ID changes, or the management key rotates after review. Verify a delayed deletion through refresh.
- **CLOUD-05 browser.** Exercise clearing the key input after submission, creation approval, usage acknowledgment, cancellation, button state, exact-name deletion, and English and Chinese copy with a browser-simulated provider.

Run `node --test test/database/cloud-lifecycle.test.mjs` for the local HTTP cases and `npm run test:browser` for the interface. The automated provider responses exercise the API contract. Live service behavior is covered by the acceptance workflow below.

## Live provider acceptance

The real Neon test requires a disposable organization with an organization key that can create, inspect, start, suspend, and delete projects. Use the GitHub Environment `neon-acceptance`. Set environment variables `STACKFORGE_TEST_NEON_ORG` and `STACKFORGE_TEST_NEON_REGION` and the environment secret `STACKFORGE_TEST_NEON_KEY`. Run **Neon disposable database acceptance** on `main` and select **Create and delete a disposable database in the designated Neon test organization**. The workflow is manually dispatched.

It checks the pinned project, previews and creates a disposable Neon project through StackForge, saves the application's connection, and uses `psql` with certificate and hostname verification to write and read a test value. It suspends and restarts the compute and verifies the value survived. Cleanup reviews the exact provider resource and confirms deletion. The generated provider name appears in logs so an authorized tester can locate it in Neon if cleanup cannot be confirmed.

**Verified on 2026-12-04** · The Neon Free organization in AWS Singapore passed provisioning, TLS certificate and hostname validation, `POSTGRES_URL` setup, a write followed by a suspend and restart, persistence after restart, and confirmed deletion. The acceptance commit contains the default-autosuspend fix released in v0.71.1. [Verified run](https://github.com/kentsee02/stackforge/actions/runs/47266847633)

For an interrupted run, use the workflow's optional `inspect_project` input with the exact name in the original log. Leave mutation approval off to query the original resource through the designated test organization. Windows DPAPI and Linux Secret Service have separate coverage in the native database and credential-store tests. Cloud provider backups, point-in-time restore, and lifecycle management of pre-existing projects remain in the provider console.
