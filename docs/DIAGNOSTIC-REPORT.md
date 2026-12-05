# Project diagnostic report

Open **Projects** and choose **Preview diagnostic report** after a project startup or dependency installation failure. The dialog previews the exact Markdown file that **Download report** will save. The preview and download take place on the local workspace. Sharing the downloaded file is a separate action.

The report contains the StackForge version, OS and architecture, the last observed operation state, relevant tool versions, and startup check codes with their results. It uses fixed English messages for errors recognized in the current session's log. Unknown log lines are omitted, so a report can have a useful environment and check summary even when the log contains no recognized error. Program output remains available in the existing log view.

Only the report's fixed diagnostic vocabulary and selected numeric tool versions are exported. The report leaves out environment values, connection strings, commands, project and service names, paths, and arbitrary log text. Generating it runs the existing read-only scans and tool version probes. It does not contact a database or run a project command.

## Acceptance cases

- A failed custom install exports the recognized lockfile mismatch and npm resolution error. A failed startup exports the recognized Prisma connection error. Injected URLs, log text, service names, private paths, commands, and a tool version suffix do not appear in either report.
- The preview route rejects requests with an invalid workspace token, a foreign origin, or an unsupported operation. Preparing the report leaves saved project settings unchanged.
- The browser opens the preview from a failed dependency install, downloads the exact preview bytes, and restores focus when dismissed with Escape. The same preview opens at a phone width in Chinese.

```sh
node --test test/projects/project-support-report.test.mjs
npm run test:browser
```
