# Release StackForge

1. Update the version in `package.json` and `package-lock.json` and document the changes in [delivery history](PRODUCT-DELIVERY-HISTORY.md).
2. Push the release commit to `main` and wait for its push CI run to succeed. In GitHub Actions, run **Prepare release draft** on `main`. Enter the tag, the full tested commit SHA and an optional English summary.
3. Check the **Clean release ZIP** jobs for Windows, macOS and Linux. The workflow downloads the GitHub source ZIP for the verified commit into a clean path on each runner. It launches the extracted app with Node.js 22.12.0 and checks the version, dashboard HTML, assets and overview API without installing app dependencies. A failed check prevents draft creation.
4. Review the draft's target commit and English notes in GitHub Releases. Publish the draft after review. Download the public tag ZIP and check that it matches the tested source.

To run one ZIP check locally, extract a clean copy with no prior workspace state, then run the following from the current checkout:

```sh
node scripts/integration/release-zip.mjs ../stackforge-0.73.1 v0.73.1
```

The check uses the Windows CMD launcher on Windows and `npm run launch` on macOS and Linux, each with an isolated loopback port. It creates workspace state inside the extracted folder. Extract a fresh copy for each run. Browser interaction is covered separately by the push CI suite.

## Versioning policy (1.0.0+)

StackForge follows strict [Semantic Versioning 2.0.0](https://semver.org/) with release-driven version bumps after `1.0.0`:

- **Development commits keep the published version:** Regular bug fixes, refactors, static-check improvements, and feature PRs on `main` leave `package.json` and `package-lock.json` at the last released version and record user-facing changes under `## Unreleased` in [delivery history](PRODUCT-DELIVERY-HISTORY.md).
- **1 version = 1 release:** Version numbers change only in a dedicated release commit paired 1:1 with a Git tag and GitHub Release created through **Prepare release draft** after push CI passes cleanly.
- **Compatibility contracts:** StackForge's public contracts comprise `.stackforge/` persisted state formats, the local HTTP API, generated project layouts and launchers, documented CLI commands and environment variables, and the minimum Node.js engine requirement:
  - **PATCH (`1.0.x`):** Backward-compatible bug fixes, security hardening, performance improvements, and internal refactors with no new user-facing surface.
  - **MINOR (`1.x.0`):** Backward-compatible user-facing capabilities, new supported stacks or runtime workflows, or newly supported configuration options.
  - **MAJOR (`x.0.0`):** Breaking changes to `.stackforge/` data compatibility, supported minimum Node.js versions, generated launcher contracts, or removed documented features/settings.
