# Contributing to StackForge

Use Node.js 22.12 or later. Run `npm ci` after cloning, then run `npm test` and `npm run check`. Start the local UI with `npm start`. The generator has no third-party runtime dependencies.

Use the [code map](docs/CODE-MAP.md) to find a feature and its tests. See the [architecture specification](ARCHITECTURE.md) for dependency and compatibility rules. For a new stack, declare its options in `src/generation/catalog.mjs`, then extend the templates and generator. Add meaningful coverage for supported combinations, generated output, and failure recovery. Keep the server local, preserve existing directories, exclude `.env` from commits, and never interpolate user input into shell commands.

For interface changes, support both English and Chinese. Add message pairs to `public/shared/messages.js`. Use `{name}` slots for runtime values and `setText` from `public/shared/i18n.js` for dynamic text so a user can switch languages without reloading. Use `data-i18n` and corresponding attribute bindings for static copy. Keep user names, paths, code, and external CLI output intact. English is the default, and generated project documentation is written in English.

Describe the problem, resulting behavior, and validation in English when submitting an issue or pull request. Do not commit generated test projects, node_modules, temporary logs, task records, or credentials. Real integration tests create local projects and persistent Docker volumes; `--github` additionally creates and retains a private remote repository.

## Formatting

Follow `.editorconfig` for indentation and `.gitattributes` for line endings. Code style is enforced with Prettier (`npm run format` to apply, `npm run format:check` to verify) using `.prettierrc.json` (`printWidth: 115`, `endOfLine: "lf"`). `public/shared/messages.js` is listed in `.prettierignore` to preserve its compact translation pair layout. Keep unrelated formatting out of behavior changes. Break up long conditions and statements where a name or an early return makes them easier to read.

## Static checks

`npm run check` runs in-process AST JavaScript syntax checks (`scripts/check-syntax.mjs`), AST architecture boundary checks (`scripts/check-architecture.mjs`), English source-key localization checks (`scripts/check-localization.mjs`), `oxlint` (`npm run lint`), parallel TypeScript checks (`npm run check:types` via `scripts/check-types.mjs`), and Prettier formatting checks (`npm run format:check`). `npm run check:types` validates `checkJs: true` across `src/**/*.mjs` (`tsconfig.check.json`) and `public/**/*.js` (`tsconfig.public.json`), plus `strict: true` JSDoc checks across 33 core contracts, discovery, runtime, and workflow modules (`tsconfig.strict.json`). Linting and type checking run as development checks only and emit no runtime artifacts.

## Preparing a release

Run **Prepare release draft** from the repository's Actions tab on `main` when a version is ready. Enter the version tag, such as `v0.32.3`. The workflow uses the selected `main` commit by default. To release a previously tested commit, enter its full SHA. The workflow checks the version in both package files and the CI result for that exact commit on `main`.

An optional English summary goes before the generated release notes. Open Releases from the workflow summary while signed in with repository write access. Find the version marked **Draft**, choose **Edit**, and review the changes and installation instructions before publishing.
