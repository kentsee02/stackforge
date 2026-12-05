# Local AI assistance

StackForge can use an installed GGUF text model in a local Ollama server. Run Ollama on the same computer and download a model with `ollama pull qwen2.5:1.5b`. Each AI panel shows its controls when the workflow is available. Select a model and request a suggestion. Use **Refresh models** after installing a model while the page is open. The default API address is `127.0.0.1:11434`. If Ollama uses a different loopback port, set `STACKFORGE_OLLAMA_PORT` when starting StackForge. [Ollama local setup](https://docs.ollama.com/quickstart)

## Workflows

- **AI stack guide** appears below the presets on **Create project**. Describe what you want to build, select a model, and click **Suggest a stack**. **Use this stack** updates the form and runs preflight. Generation starts when you submit the form.
- **AI startup assistant** appears after **Projects → Startup configuration → Detect startup configuration** finds options for an imported or cloned project. Select a model and click **Suggest a startup draft**. Use **Add to draft** on the options you want, review each service's working directory, command, and port, then click **Save startup configuration**.
- **AI failure explanation** appears after a report loads in **Preview diagnostic report** following an installation or startup failure. Review the redacted report, select a model, and click **Explain failure**. Read the evidence and open questions, then use the suggested links to open the relevant workspace panels.

## Data used for inference

The integration sends requests to a loopback address and checks installed model metadata for a local GGUF model. Remote aliases and cloud model names are rejected. The diagnostic input excludes raw logs, project paths, commands, and configuration values. Startup inference receives the projected candidate fields listed above. Stack inference receives the brief and public stack catalog. Model output is displayed as text, and every proposed stack and startup choice is checked again against StackForge's options. [Ollama local-only settings](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)

The selected language is sent with each request. Model output quality and latency depend on the installed model. Large models can take longer to load. A request can be cancelled from the current panel.

## Verification

- `node --test test/projects/local-ai.test.mjs` exercises the loopback protocol with a fixture server, including a remote alias, an unreviewed report, a bad stack, and invalid startup option IDs.
- `npm run test:browser` verifies the three workspace entry points, language selection, applying a stack, and editing a startup draft before saving.
- `node scripts/integration/local-ai.mjs qwen2.5:1.5b` exercises the three API flows against a running Ollama instance with that model already present. Set `STACKFORGE_OLLAMA_PORT` to use an isolated local server.
