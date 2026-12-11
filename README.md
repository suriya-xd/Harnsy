# Harnsy: an ideation harness for Claude Code

> **Status: designed, not yet built.** This repo holds the approved design and the step-by-step implementation plan. Code lands next.

Harnsy is a VS Code extension that turns the start of a project into a deliberate planning phase. Claude interviews you one question at a time until every idea is out. Nothing enters the plan unless you accept it, and the finished plan is a set of Markdown files that Claude Code then builds from.

## The problem

When you start a project with an AI coding agent, planning is usually thin. Some of your ideas never reach the plan, and the agent adds features you never asked for. Harnsy fixes both:

- **Nothing is lost.** A structured interview walks through vision → users → features → stack → design → review.
- **Nothing sneaks in.** Claude can only *propose* items. Only a click from you makes an item `accepted`, and the plan store enforces this in code and in unit tests.
- **Your ideas get pushback.** Ideas you suggest go through a critique-then-confirm loop: Claude checks each one against the current plan, points out conflicts with accepted items, and only then asks you to confirm.

## How it works

```
VS Code extension host (Node, TypeScript)
 ├─ IdeationSession    Claude Agent SDK query(), streamed
 ├─ PlanStore          .ideation/plan.json — single source of truth
 ├─ planTools (MCP)    in-process tools Claude must use to touch the plan
 ├─ MarkdownRenderer   plan.json → docs/plan/*.md (pure function)
 └─ Handoff            sign-off → CLAUDE.md + BUILD.md → launch Claude Code
React webview
 ├─ Chat pane          streamed interview, inline Confirm buttons
 └─ Plan pane          stage progress, item cards with ✓ accept / ✗ reject / park
```

- **Agent design.** Claude gets a small set of custom MCP tools: `record_user_idea`, `review_idea`, `propose_item`, `ask_question`, `advance_stage` and `get_plan`. Built-in file and shell tools are disabled during ideation, so the interview can never edit code.
- **Stage gates.** `advance_stage` only succeeds when the stage's checklist is met. For example, every MVP feature needs a priority and an acceptance criterion.
- **Deterministic output.** `PROJECT.md`, `FEATURES.md`, `TECH_STACK.md`, `DESIGN.md` and `DECISIONS.md` are regenerated from `plan.json` on every change. Rejected and parked items are listed as "Out of scope" or "Later" so the builder knows they were left out on purpose.
- **Cost-aware handoff.** Ideation runs on the API through the Agent SDK. On sign-off, building is handed to your existing Claude Code in an integrated terminal, since that's where most tokens are spent. Reopening the plan later appends a dated "Plan changes" diff so a running build sees what changed.

## Docs

- [Design](docs/design/2026-12-09-ideation-harness-design.md): goals, approaches considered, architecture, risks
- [Implementation plan](docs/superpowers/plans/2026-12-09-ideation-harness.md): build order

## Planned stack

TypeScript · VS Code Extension API · `@anthropic-ai/claude-agent-sdk` · React + Vite webview · Vitest · `@vscode/test-electron`
