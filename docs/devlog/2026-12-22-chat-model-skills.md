# Chat-only rail and model selection

The rail uses the existing HTTP runner without starting a PTY. Remove the raw view, toggle, xterm loading and stale view preference handling. Retain the server WebSocket endpoint for compatibility. Move agent and model controls next to the message. Skills inserts an editable CataBull command; on submit, use the existing mode expansion for non-Claude agents.

Model IDs are validated by the browser and server and passed to agentPrintArgs as a separate --model argument. Empty means CLI default. Save choices per chat and remember each agent’s selection locally. Codex suggests its bundled visible catalog; Claude uses aliases; OpenCode and OpenClaw use bounded CLI listing calls. Hermes supports default, custom and previously chosen IDs. Catalog failure does not block manual entry. No account access is inferred from a model suggestion.

## QA
- PASS: CLI argument tests, unsupported input, catalog filtering and session behavior. Chromium smoke verifies a legacy raw preference and Skills insertion without submitting.
- PASS: isolated browser agent switch, custom validation, reload persistence, request payload and phone width check.
- PARTIAL: Codex and Claude received selected IDs but both CLI logins failed renewal. No credential changes. Other providers not live-tested.

## Remaining
- [ ] Review and merge into dev after CI.
- [ ] Repeat a live reply with renewed provider login.
- [ ] Check account-specific availability and resume behavior on each supported CLI.
