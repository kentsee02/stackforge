# Local AI assistance

StackForge can use an installed GGUF text model in a local Ollama server. Run Ollama on the same computer and install a model first. Open an AI panel, select a model, and request a suggestion. The default API address is `127.0.0.1:11434`. If Ollama uses a different loopback port, set `STACKFORGE_OLLAMA_PORT` when starting StackForge. [Ollama local setup](https://docs.ollama.com/quickstart)

## Workflows

- **AI failure explanation** opens inside the diagnostic report dialog after an installation or startup failure. Review the report above the button. StackForge sends the same report, including known diagnostic signals and anonymized service roles. The response separates evidence and open questions, and StackForge supplies links to relevant workspace panels.
- **AI stack guide** takes a short project brief in Create. It offers up to two combinations from the live catalog. **Use this stack** updates the form and runs preflight. Generation starts when you submit the form.
- **AI startup assistant** opens after detecting startup options for an imported or cloned project. It uses relative service folders, script labels, roles, and ports. Select **Add to draft**, review the exact command and fields already identified by StackForge, then save the startup configuration.

## Data used for inference

The integration sends requests to a loopback address and checks installed model metadata for a local GGUF model. Remote aliases and cloud model names are rejected. The diagnostic input excludes raw logs, project paths, commands, and configuration values. Startup inference receives the projected candidate fields listed above. Stack inference receives the brief and public stack catalog. Model output is displayed as text, and every proposed stack and startup choice is checked again against StackForge's options. [Ollama local-only settings](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)

The selected language is sent with each request. Model output quality and latency depend on the installed model. Large models can take longer to load. A request can be cancelled from the current panel.

## Verification

- `node --test test/projects/local-ai.test.mjs` exercises the loopback protocol with a fixture server, including a remote alias, an unreviewed report, a bad stack, and invalid startup option IDs.
- `npm run test:browser` verifies the three workspace entry points, language selection, applying a stack, and editing a startup draft before saving.
- `node scripts/integration/local-ai.mjs qwen2.5:1.5b` exercises the three API flows against a running Ollama instance with that model already present. Set `STACKFORGE_OLLAMA_PORT` to use an isolated local server.
