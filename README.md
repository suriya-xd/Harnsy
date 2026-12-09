# Ideation Harness

Claude interviews you to build a project plan, then hands off to Claude Code.

- Install: `npm ci && npm run build && npm run package`, then install the .vsix (VS Code: Extensions -> ... -> Install from VSIX).
- Commands: "Ideation: New Project", "Ideation: Open Plan", "Ideation: Approve BUILD.md", "Ideation: SDK Check".
- On first use you are prompted for an Anthropic API key. It is stored in VS Code SecretStorage and usage is billed per token on the Anthropic API.
- Run "Ideation: SDK Check" first to verify the packaged extension can reach Claude.
- New Project works in an empty folder; plan docs are written to `docs/plan/` and state to `.ideation/`.
- Building on Windows produces a win32-only .vsix (the SDK ships a platform-specific binary).
- Tests: `npm test` (unit), `npm run test:e2e` (smoke test in a downloaded VS Code; makes no API calls).
- Manual end-to-end checklist: `docs/manual-e2e-checklist.md`.
