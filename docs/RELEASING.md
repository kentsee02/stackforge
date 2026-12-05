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
