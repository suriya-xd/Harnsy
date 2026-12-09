# Ideation Harness — VS Code extension (design + build plan)

## Context

When the user starts a project with Claude today, planning is thin: some of their ideas never reach the plan, and ideas they didn't want get added. Only experienced developers think to ideate thoroughly with Claude first. This harness makes planning a deliberate, visible phase: Claude interviews the user until every idea is out, nothing enters the plan without the user's explicit acceptance, and the result is a set of markdown files that Claude Code then builds from.

Audience: the user's own workflow (personal tool, sideloaded `.vsix`, no marketplace polish).
Success: at sign-off the user looks at the plan panel and thinks "that's everything I want and nothing I don't"; the build phase then sticks to it.

## Goals / non-goals / anti-goals

- **Goals:** structured one-question-at-a-time interview; visual, interactive plan; user-controlled accept/reject/park; deterministic md output; clean handoff to Claude Code.
- **Non-goals (v1):** multi-user/collab, marketplace publishing, live UI mockup generation, running the build inside the extension, projects with existing code.
- **Anti-goals:** Claude silently adding scope; md files drifting from what the panel shows; a build phase that ignores rejected/parked items.

## Approaches considered

| | Approach | Trade-off | Outcome |
|---|---|---|---|
| A | Claude Code plugin + local web page | least code; feels bolted on | not chosen |
| B | Claude Code plugin + thin VS Code panel | native, small; chat stays in Claude Code | recommended, not chosen |
| C | **Full extension driving Claude via Agent SDK** | own chat UX + full control; Agent SDK requires API-key billing (no claude.ai login for SDK apps, per code.claude.com/docs/en/agent-sdk/overview) | **chosen by user** |

Refinement agreed: **ideation runs in the extension (API key); development hands off to the user's existing Claude Code (subscription)**, since the build is where most tokens go.

## Architecture

TypeScript VS Code extension (required) + React webview (my call).

```
extension host (Node)
 ├─ IdeationSession   — wraps @anthropic-ai/claude-agent-sdk query(); streams messages
 ├─ PlanStore         — owns .ideation/plan.json (single source of truth), emits change events
 ├─ planTools (MCP)   — in-process custom tools Claude must use to touch the plan
 ├─ MarkdownRenderer  — plan.json → md files (pure function, regenerated on every change)
 └─ Handoff           — sign-off: freeze, write CLAUDE.md + BUILD.md, launch Claude Code
webview (React)
 ├─ Chat pane         — streamed conversation, question prompts
 └─ Plan pane         — stage progress, sections, item cards with ✓ / ✗ / park
```

The webview ⇄ host contract is `postMessage` with typed messages; the webview never writes files.

### Plan model (`.ideation/plan.json`)
- `stage`: `vision | users | features | stack | design | review | signed_off`
- Sections: `vision` (problem, pitch, goals, non-goals, anti-goals), `users` (personas), `features`, `stack`, `design` (palette, typography, tone, components, screens list), `decisions` log.
- Every item: `{ id, section, title, detail, origin: "user"|"claude", status: "accepted"|"proposed"|"rejected"|"parked", priority?: "mvp"|"later", createdAt }`.
- Statuses extended: `captured` (user's idea, awaiting confirm) and `superseded` (replaced by a later accepted item; keeps `supersededBy`).
- Each item may carry `review: { verdict: "solid"|"concerns", concerns: string[], conflictsWith: id[] }`.
- Invariant: **nothing becomes `accepted` except by a user click** (in the panel or an inline Confirm button in chat). Claude's tools can only create `captured` / `proposed` items. Enforced in PlanStore, unit-tested.

### Critique-then-confirm loop for the user's own ideas (user decision)
Every user message that isn't a question goes through a discussion step before anything is accepted:
1. Claude records it with `record_user_idea` (quotes the user's words) → `captured` card.
2. Claude critically reviews it against the current plan via `review_idea`: contradictions with accepted items, things it would break, usefulness, design quality.
3. **Concerns found** → Claude explains them plainly in chat (naming conflicting items), suggests alternatives, and the discussion continues; the user may revise, drop, or accept anyway.
4. **Solid** → Claude briefly acknowledges it's sound and asks for confirmation; chat shows an inline **Confirm** button (mirrors the panel card).
5. Accepting an item flagged `conflictsWith` prompts the user to mark the conflicting items `superseded` or keep both.
Questions from the user are just answered — no capture, no card.

### Claude's tools (Agent SDK in-process MCP server)
`record_user_idea` (quotes the user's words → `captured`), `review_idea` (attach verdict/concerns/conflicts to a captured item), `propose_item` (→ proposed card), `update_item_detail` (only on proposed/user items, never status), `ask_question` (structured question with optional choices, rendered in chat), `advance_stage` (allowed only when the stage checklist is satisfied), `get_plan`. Built-in file/bash tools disabled during ideation (via `tools`/`disallowedTools` + `canUseTool`; see technical notes) — ideation never edits code.

System prompt: interview one question at a time; capture the user's ideas faithfully; mark own suggestions as proposals; never re-propose rejected items; per-stage checklist (e.g. Features: every accepted feature has priority + one acceptance criterion; Stack: each layer chosen with rationale; Design: palette, type, tone, screen list).

Model: `claude-opus-5-5`, session persisted via SDK sessions so ideation resumes across VS Code restarts. Auth: `ANTHROPIC_API_KEY` stored in VS Code `SecretStorage`, prompted on first run.

### Generated files (in the new project root)
`.ideation/plan.json` (canonical) → `docs/plan/PROJECT.md`, `FEATURES.md`, `TECH_STACK.md`, `DESIGN.md`, `DECISIONS.md`. Only accepted items appear in body sections; rejected + parked listed under "Out of scope" / "Later" so the builder knows they were deliberately excluded.

### Sign-off & handoff
"Sign off & build" (enabled at `review` stage) → confirm dialog → `stage = signed_off` (plan read-only; "Reopen ideation" unlocks; on re-sign-off CLAUDE.md and BUILD.md are regenerated and a dated "Plan changes" section is appended listing added / removed / superseded items, so a running Claude Code build sees the delta — user decision) → write `CLAUDE.md` (points to `docs/plan/*`, rule: build only accepted MVP items, ask before adding scope) and `BUILD.md` (milestones derived from MVP features; generated by one Claude call, shown for approval) → launch Claude Code: open an integrated terminal and run `claude "Read CLAUDE.md and BUILD.md, then start milestone 1"` (fallback that always works; if the Claude Code extension exposes a command to open with a prompt, prefer it — builder to verify).

## Technical notes from builder check (apply these)
- Disable built-in tools with the SDK `tools` / `disallowedTools` option plus a `canUseTool` that denies anything not ours — `allowedTools` only pre-approves, it does not restrict. Plan tools appear to Claude as `mcp__plan__<name>`.
- In-process MCP tools (`createSdkMcpServer`) require streaming input (prompt as an async iterable) — build `IdeationSession` that way from the start.
- **Biggest risk: packaging.** The SDK is ESM and spawns the Claude Code CLI as a subprocess; bundling can break the CLI path and VS Code's `process.execPath` is Electron. Ship the SDK unbundled in `node_modules` or set the executable path explicitly. Prove a "hello" query works from the installed `.vsix` on Windows in build step 1.
- Persist the SDK session id in `workspaceState`; on resume inject a fresh `get_plan` snapshot (plan.json stays canonical; compaction can drop history).
- Pass the API key via the SDK `env` option, not global `process.env`.
- Handoff: launch via `vscode.window.createTerminal` + `terminal.sendText` (avoid shell-specific quoting); prefer a Claude Code extension command only if one is verified to exist.

## Builder calls (minor, decided)
- `ask_question` returns immediately; Claude ends its turn; the user's answer arrives as the next message.
- "New Project" uses the open workspace folder; refuses if it already contains source code.
- `advance_stage` checklist is enforced in code by PlanStore; failures return an error result listing what's missing.
- BUILD.md approval: preview with Approve / Regenerate / Edit.
- Chat shows tool calls as small chips; thinking hidden.

## Repo layout (new extension project; Rough_notes is currently empty)
```
package.json            # contributes: command "Ideation: New Project", "Ideation: Open Plan", view container
src/extension.ts
src/session/IdeationSession.ts
src/plan/PlanStore.ts  src/plan/types.ts  src/plan/tools.ts  src/plan/render.ts
src/handoff/Handoff.ts
webview/                # React + Vite build → media/
test/                   # vitest unit tests (PlanStore, render, tools); @vscode/test-electron smoke test
```

## After approval
Save this design to `docs/design/2026-12-09-ideation-harness-design.md` in the new extension repo (Rough_notes is empty; `git init` there), then turn it into a step-by-step implementation plan before writing code.

## Build order
1. Scaffold extension + webview build; empty panel opens.
2. `types.ts` + `PlanStore` + `render.ts` with unit tests (pure, TDD-friendly).
3. Plan pane UI bound to PlanStore (accept/reject/park round-trip, file regenerates).
4. `tools.ts` + `IdeationSession` (Agent SDK, API key from SecretStorage), chat pane streaming.
5. Stage checklists + `advance_stage` gating; progress bar.
6. Handoff: sign-off, CLAUDE.md/BUILD.md, launch Claude Code.
7. Package `.vsix`, install locally.

## Left to the builder
Webview styling details; exact checklist wording; React state library (none needed likely); how BUILD.md milestones are phrased.

## Verification
- Unit: PlanStore invariant (no Claude tool can set `accepted`; only the UI confirm path can), superseding flow, "Plan changes" diff on re-sign-off, render output snapshots, rejected items never in body sections.
- Extension smoke test (`@vscode/test-electron`): command opens panel; plan.json changes reflect in panel.
- Manual end-to-end: in a blank folder run "Ideation: New Project", complete a short interview for a toy app; state one idea that contradicts an accepted one (Claude must flag the conflict) and one solid idea (Claude acknowledges + inline Confirm); reject one Claude proposal, park one, sign off → check `docs/plan/*.md` match the panel exactly, CLAUDE.md/BUILD.md exist, terminal launches `claude` and it starts milestone 1 without the rejected feature.
