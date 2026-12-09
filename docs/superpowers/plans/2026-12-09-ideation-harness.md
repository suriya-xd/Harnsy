# Ideation Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A VS Code extension where Claude interviews the user to build a project plan (user confirms every item), renders it as markdown, and hands off to Claude Code for the build.

**Architecture:** Extension host owns all state: `PlanStore` (canonical `.ideation/plan.json`), pure `render`/`handoff` functions that write markdown, and an `IdeationSession` wrapping the Claude Agent SDK `query()` in streaming-input mode with in-process MCP plan tools. A React webview (chat + plan panes) talks to the host only via typed `postMessage`; it never writes files.

**Tech Stack:** TypeScript, VS Code Extension API (`^1.95`), `@anthropic-ai/claude-agent-sdk`, `zod`, React 18 + Vite (webview), esbuild (extension host), vitest, `@vscode/test-electron`, `@vscode/vsce`.

**Spec:** `docs/design/2026-12-09-ideation-harness-design.md`

## Global Constraints

- Model: `claude-opus-5-5`.
- Auth: API key in VS Code `SecretStorage` (key `ideation.anthropicApiKey`), passed only via SDK `options.env` (`{ ...process.env, ANTHROPIC_API_KEY: key }`), never assigned to global `process.env`.
- **Nothing becomes `accepted` except via the UI confirm path.** No MCP tool handler may set `accepted`, `rejected`, `parked`, or `superseded`.
- Ideation never touches code: `options.tools = []`, `settingSources = []`, `canUseTool` denies any tool not starting with `mcp__plan__`.
- MCP server name is `plan`; tools appear to the model as `mcp__plan__<name>`.
- The SDK is marked `external` in esbuild and shipped unbundled in the `.vsix` `node_modules`.
- Generated plan files: `.ideation/plan.json` (canonical), `docs/plan/{PROJECT,FEATURES,TECH_STACK,DESIGN,DECISIONS}.md`, plus `CLAUDE.md` and `BUILD.md` at sign-off, all in the user's project root.
- Webview never writes files; all mutations go through host message handlers.

## Review Focus

1. **Corrupt or hand-edited `plan.json`** → load reports a readable error, renames the bad file to `plan.json.bak-<timestamp>`, and never silently overwrites it. (Task 2 test)
2. **Claude re-proposes a rejected idea** (same title, different case/whitespace) → `propose_item` returns `isError` naming the rejected item. (Task 4 test)
3. **Tool called with an unknown or wrong-status item id** (e.g. `review_idea` on an accepted item) → `isError` result, plan unchanged. (Task 4 test)
4. **API key missing/invalid or network drop mid-turn** → chat shows the error, input re-enables, plan untouched, next message works. (Task 5 test)
5. **VS Code restart / webview reload mid-ideation** → panel rehydrates from `plan.json`; the session resumes with the saved session id and receives a fresh plan snapshot. (Task 5 test + Task 8 manual)

---

### Task 1: Scaffold + SDK packaging spike

Proves the biggest risk first: the Agent SDK runs from an installed `.vsix` on Windows.

**Files:**
- Create: `package.json`, `tsconfig.json`, `esbuild.mjs`, `vitest.config.ts`, `.vscodeignore`, `.gitignore`, `src/extension.ts`, `src/auth.ts`
- Test: `test/auth.test.ts`

**Interfaces:**
- Produces: `getApiKey(secrets: vscode.SecretStorage, prompt: () => Promise<string | undefined>): Promise<string | undefined>` in `src/auth.ts` — returns the stored key, or prompts, stores and returns it; returns `undefined` if the user cancels.
- Produces: `activate(context)` registering commands `ideation.sdkCheck`, `ideation.newProject`, `ideation.openPlan` (the latter two are stubs until Task 6).

- [ ] **Step 1:** `npm init`; install the deps above. `package.json`: `"main": "./dist/extension.js"`, `"engines": {"vscode": "^1.95.0"}`, contributes the three commands (titles "Ideation: SDK Check", "Ideation: New Project", "Ideation: Open Plan"). Scripts: `build` (esbuild + vite), `test` (vitest run), `package` (vsce package). `esbuild.mjs`: platform node, format cjs, `external: ["vscode", "@anthropic-ai/claude-agent-sdk"]`. `.vscodeignore` must NOT exclude `node_modules/@anthropic-ai/**`. `.gitignore`: `node_modules`, `dist`, `media`, `*.vsix`.
- [ ] **Step 2: Failing test** `test/auth.test.ts` (mock SecretStorage as an in-memory map):
  - `returns stored key without prompting` → prompt mock not called.
  - `prompts, stores and returns when none stored` → `secrets.get("ideation.anthropicApiKey")` equals the prompted value.
  - `returns undefined and stores nothing when prompt cancelled`.
- [ ] **Step 3:** Run `npx vitest run test/auth.test.ts` → FAIL (module missing).
- [ ] **Step 4:** Implement `getApiKey`. Implement `ideation.sdkCheck`: since the SDK is ESM, load it with `await import("@anthropic-ai/claude-agent-sdk")`; run `query({ prompt: "Reply with exactly: pong", options: { model: "claude-opus-5-5", tools: [], settingSources: [], env: {...process.env, ANTHROPIC_API_KEY: key} } })`; show the `result` message's `result` text in an info message, or the error.
- [ ] **Step 5:** `npx vitest run` → PASS.
- [ ] **Step 6: Packaging check:** `npm run build && npm run package`; `code --install-extension ideation-harness-0.0.1.vsix`; reload; run "Ideation: SDK Check" → expect "pong". If it fails to spawn, set `pathToClaudeCodeExecutable` to the native binary resolved under the extension's `node_modules/@anthropic-ai/claude-agent-sdk`, and record what worked in a comment in `src/extension.ts`. **Do not continue to Task 5 until this passes.**
- [ ] **Step 7:** Commit `feat: scaffold extension and verify Agent SDK runs from vsix`.

---

### Task 2: Plan model + PlanStore

**Files:**
- Create: `src/plan/types.ts`, `src/plan/PlanStore.ts`, `src/plan/checklists.ts`
- Test: `test/plan/PlanStore.test.ts`, `test/plan/checklists.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  - `Stage = "vision"|"users"|"features"|"stack"|"design"|"review"|"signed_off"`, with `STAGES` as the ordered array.
  - `Section = "vision"|"users"|"features"|"stack"|"design"|"decisions"`.
  - `Status = "captured"|"proposed"|"accepted"|"rejected"|"parked"|"superseded"`.
  - `Review = { verdict: "solid"|"concerns"; concerns: string[]; conflictsWith: string[] }`.
  - `Item = { id: string; section: Section; title: string; detail: string; origin: "user"|"claude"; status: Status; priority?: "mvp"|"later"; quote?: string; review?: Review; supersededBy?: string; createdAt: string }`.
  - `Plan = { version: 1; projectName: string; stage: Stage; items: Item[]; signOffs: { at: string; acceptedIds: string[] }[] }`.
- Produces (`PlanStore`), constructor `(rootDir: string, fs?: FsLike)`:
  - `load(): Promise<Plan>`, `create(projectName: string): Promise<Plan>`, `get(): Plan`, `onDidChange(listener: (p: Plan) => void): () => void`.
  - Claude-side mutations: `addCaptured(section, title, detail, quote): Item`, `addProposed(section, title, detail, priority?): Item`, `setReview(id, review)`, `updateDetail(id, { title?, detail?, priority? })`, `advanceStage(): { ok: true; stage: Stage } | { ok: false; missing: string[] }`.
  - User-side mutations (UI only): `userDecide(id, status: "accepted"|"rejected"|"parked", opts?: { supersede?: string[] })`, `addUserItemDirect(section, title, detail): Item` (used by the panel's "+ add" button; creates an accepted item), `signOff(): Plan`, `reopen(): void`.
  - Every mutation persists (atomic write: temp file + rename) and emits change. IDs: section prefix + counter (`F1`, `S1`, `D1`, `V1`, `U1`, `X1` for decisions).
- Produces (`checklists.ts`): `missingFor(stage: Stage, plan: Plan): string[]`.
  - `vision`: ≥1 accepted vision item.
  - `users`: ≥1 accepted users item.
  - `features`: ≥1 accepted feature; every accepted feature has `priority` and a non-empty `detail` (used as its acceptance criterion).
  - `stack`: ≥1 accepted stack item.
  - `design`: accepted design items whose titles start with `Palette`, `Typography`, `Tone`, `Screens` (case-insensitive).
  - `review`: no `captured` or `proposed` items remain.

- [ ] **Step 1: Failing tests** (in-memory FsLike):
  - `addProposed creates status proposed origin claude`; `addCaptured creates status captured origin user with quote`.
  - `claude-side mutations never produce accepted`: run every Claude-side method; assert no item ends up `accepted`/`rejected`/`parked`/`superseded`.
  - `setReview throws on non-captured item`; `updateDetail throws on accepted/rejected item`; `unknown id throws`.
  - `userDecide accepted with supersede marks targets superseded and sets supersededBy`.
  - `advanceStage refuses with missing list` (features stage, accepted feature without priority → missing mentions its id); `advanceStage moves to next stage when satisfied`; `advanceStage from review returns ok false` (only `signOff` leaves review).
  - `signOff requires stage review and records acceptedIds`; `reopen sets stage review and plan becomes mutable`; `mutations throw while signed_off`.
  - `load of corrupt json renames to .bak-<ts> and throws PlanLoadError`.
  - `persist round-trips through load`.
- [ ] **Step 2:** `npx vitest run test/plan` → FAIL.
- [ ] **Step 3:** Implement `types.ts`, `checklists.ts`, `PlanStore.ts`.
- [ ] **Step 4:** `npx vitest run test/plan` → PASS.
- [ ] **Step 5:** Commit `feat: plan model and store with user-only acceptance`.

---

### Task 3: Markdown renderer

**Files:**
- Create: `src/plan/render.ts`, `src/plan/writeDocs.ts`
- Test: `test/plan/render.test.ts`

**Interfaces:**
- Consumes: `Plan`, `Item` (Task 2).
- Produces: `renderDocs(plan: Plan): Record<"PROJECT.md"|"FEATURES.md"|"TECH_STACK.md"|"DESIGN.md"|"DECISIONS.md", string>` (pure). Also `writeDocs(rootDir, plan, fs?)`, which writes into `docs/plan/` and is subscribed to `PlanStore.onDidChange` in Task 6.
- Section → file: vision+users → PROJECT, features → FEATURES, stack → TECH_STACK, design → DESIGN, decisions → DECISIONS.
- Each file: `# <Title>` heading, then a body of **accepted items only** (`## <id> <title>`, detail, priority for features, `(origin: you|Claude)`), then `## Later` (parked) and `## Out of scope` (rejected and superseded, each with a one-line reason: rejected / superseded by X). Captured and proposed items never appear. The header line reads `<!-- generated from .ideation/plan.json — edit via the Ideation panel -->`.

- [ ] **Step 1: Failing tests:** `body contains only accepted items`; `rejected appears only under Out of scope`; `parked appears only under Later`; `captured and proposed appear nowhere`; `superseded lists its replacement id`; `features show priority`; snapshot of a fixture plan's five files.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat: render plan to markdown docs`.

---

### Task 4: Plan MCP tools

**Files:**
- Create: `src/plan/tools.ts`
- Test: `test/plan/tools.test.ts`

**Interfaces:**
- Consumes: `PlanStore` (Task 2).
- Produces: `planToolHandlers(store: PlanStore, ui: { askQuestion(q: { question: string; choices?: string[] }): void })`, returning an object of plain async handlers keyed by tool name. Each handler returns a `CallToolResult` (`{ content: [{type:"text", text}], isError? }`). Also produces `createPlanServer(store, ui)`, which wraps those handlers with the SDK `tool(name, description, zodShape, handler)` and `createSdkMcpServer({ name: "plan", tools })`.
- Tools (zod shapes):
  - `record_user_idea {section, title, detail, quote}` → `addCaptured`; returns the new id.
  - `review_idea {id, verdict: "solid"|"concerns", concerns: string[], conflictsWith: string[]}` → `setReview`.
  - `propose_item {section, title, detail, priority?}` → errors if a rejected/superseded item has the same normalized title (lowercased, whitespace collapsed), naming that item's id. Otherwise `addProposed`.
  - `update_item_detail {id, title?, detail?, priority?}` → `updateDetail`.
  - `ask_question {question, choices?: string[]}` → `ui.askQuestion`; returns "Question shown. End your turn and wait for the user's reply."
  - `advance_stage {}` → `advanceStage`; on `ok:false`, returns `isError` with the missing list.
  - `get_plan {}` → JSON of `{stage, items}` with status and review for each item.
- Handlers catch store errors and convert them to `isError` results with the message.

- [ ] **Step 1: Failing tests** (handlers only; no SDK): `propose_item rejects re-proposal of rejected title (case/space-insensitive)`; `review_idea on accepted item returns isError and plan unchanged`; `unknown id returns isError`; `advance_stage error lists missing`; `no handler can produce accepted status` (fuzz each handler with valid args); `ask_question calls ui.askQuestion`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat: plan MCP tools`.

---

### Task 5: IdeationSession (Agent SDK wrapper) + system prompt

**Files:**
- Create: `src/session/IdeationSession.ts`, `src/session/systemPrompt.ts`, `src/session/inputQueue.ts`
- Test: `test/session/IdeationSession.test.ts`, `test/session/inputQueue.test.ts`

**Interfaces:**
- Consumes: `createPlanServer` (Task 4), `PlanStore` (Task 2), `getApiKey` (Task 1).
- Produces: `class InputQueue implements AsyncIterable<SDKUserMessage>` with `push(text: string)` and `close()`.
- Produces: `class IdeationSession` with constructor `(deps: { store: PlanStore; apiKey: string; cwd: string; resumeId?: string; queryFn?: typeof query; onEvent: (e: SessionEvent) => void; onSessionId: (id: string) => void })` and methods `start(): void`, `send(text: string): void`, `interrupt(): Promise<void>`, `dispose(): void`.
- `SessionEvent` = `{kind:"assistant_text", text}` | `{kind:"tool_chip", name}` | `{kind:"question", question, choices?}` | `{kind:"turn_end"}` | `{kind:"error", message}`.
- Query options: `model: "claude-opus-5-5"`, `systemPrompt: buildSystemPrompt()`, `tools: []`, `settingSources: []`, `mcpServers: { plan: createPlanServer(...) }`, `allowedTools: ["mcp__plan__*"]`, `canUseTool` → `{behavior:"allow"}` for names starting with `mcp__plan__`, otherwise `{behavior:"deny", message:"Ideation can only use plan tools."}`, `env: {...process.env, ANTHROPIC_API_KEY: apiKey}`, `cwd`, `resume: resumeId`.
- Map SDK messages: `system/init` → `onSessionId(session_id)`; `assistant` text blocks → `assistant_text`; `tool_use` blocks → `tool_chip` (strip the `mcp__plan__` prefix); `result` → `turn_end`, or `error` when `is_error` or the subtype starts with `error_`. A thrown iterator becomes `error`, after which the session restarts lazily on the next `send` (with `resume`).
- On start and on resume, the first queued message is a context message: `"Current plan snapshot:\n" + JSON of get_plan`, followed by "Begin the interview." when the plan has no items.
- `buildSystemPrompt(): string` must state these rules, one per line: ask one question at a time; for every user message that is not a question, call `record_user_idea` (quoting the user's words) and then `review_idea`, checking contradictions with accepted items, breakage, usefulness and design quality; if there are concerns, explain them and name the conflicting ids; if the idea is solid, acknowledge it briefly and ask the user to confirm it with the Confirm button; never claim an item is accepted; your own suggestions go through `propose_item`; never re-propose rejected items; work through the stages in order and call `advance_stage` when the stage checklist is met (include the checklist text from Task 2 for every stage); answer the user's questions without recording them.

- [ ] **Step 1: Failing tests** (`queryFn` fake yields scripted SDKMessages; the queue is asserted on):
  - `inputQueue yields pushed messages in order and ends on close`.
  - `emits sessionId from init`; `maps text and tool_use to events (prefix stripped)`; `result success → turn_end`.
  - `canUseTool denies Bash and allows mcp__plan__get_plan` (capture the options the fake received).
  - `env contains ANTHROPIC_API_KEY and process.env is not mutated`.
  - `query throwing emits error event, and next send restarts with resume id`.
  - `first message on resume contains plan snapshot`.
  - `systemPrompt contains each rule` (assert key phrases: "one question at a time", "record_user_idea", "review_idea", "Confirm", "never re-propose").
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat: ideation session over Agent SDK`.

---

### Task 6: Webview (chat + plan panes) and host panel

**Files:**
- Create: `src/protocol.ts`, `src/panel/PlanPanel.ts`, `webview/index.html`, `webview/vite.config.ts`, `webview/src/main.tsx`, `webview/src/state.ts`, `webview/src/Chat.tsx`, `webview/src/PlanView.tsx`, `webview/src/ItemCard.tsx`
- Modify: `src/extension.ts` (wire `ideation.newProject` and `ideation.openPlan`)
- Test: `test/webview/state.test.ts`, `test/panel/PlanPanel.test.ts`

**Interfaces:**
- Produces (`protocol.ts`):
  - `HostToWebview = {type:"plan", plan: Plan} | {type:"event", event: SessionEvent} | {type:"busy", busy: boolean}`.
  - `WebviewToHost = {type:"send", text} | {type:"decide", id, status:"accepted"|"rejected"|"parked", supersede?: string[]} | {type:"addItem", section, title, detail} | {type:"signOff"} | {type:"reopen"} | {type:"interrupt"} | {type:"ready"}`.
- Produces: `reduce(state: ViewState, msg: HostToWebview): ViewState` in `webview/src/state.ts` (pure), with `ViewState = { plan?: Plan; messages: ChatEntry[]; busy: boolean; pendingQuestion?: {question; choices?} }`.
- Produces: `PlanPanel.show(context, store, sessionFactory)`, a singleton `WebviewPanel` in the beside column. On `ready` it posts the plan. It forwards `store.onDidChange` and session events, routes `decide` → `store.userDecide`, `addItem` → `store.addUserItemDirect` and `send` → `session.send`, and subscribes `writeDocs` to `store.onDidChange`. CSP: scripts are allowed only from the `media/` webview URI.
- `ideation.newProject`: requires an open workspace folder and refuses if it contains any of `package.json`, `src/`, `*.py`, `go.mod` or `Cargo.toml` ("Ideation starts new projects; this folder already has code"). Asks for the project name, then runs `store.create` and opens the panel. `ideation.openPlan`: runs `store.load` and opens the panel. The session id is saved in `context.workspaceState` under `ideation.sessionId`.
- UI: the left pane is chat (streamed text, tool chips, question choices as buttons that send the choice text, and an inline **Confirm** button on any assistant turn that produced a `captured` item with verdict `solid`). The right pane is the plan (a stage progress bar across `STAGES`, then one section per `Section` with item cards). Cards for `captured`/`proposed` items show ✓ / ✗ / Park; `concerns` render as a warning list. In the Design section, any `#rrggbb` hex codes in an item's detail render as color swatches, and a `Typography` item's font names are previewed in that font when it's installed (falling back to the system font). Confirming an item with `conflictsWith` opens an inline choice: "Supersede F2" or "Keep both". There is a "+ add" per section, and **Sign off & build** is enabled only when `stage === "review"` and `missingFor("review")` is empty.

- [ ] **Step 1: Failing tests:** `reduce` (`plan msg replaces plan`, `assistant_text appends to last assistant entry until turn_end`, `question sets pendingQuestion`, `busy toggles`); and `PlanPanel` with fake webview, store and session (`decide message calls store.userDecide`, `send calls session.send and posts busy true`, `store change posts plan`, `newProject refuses folder containing package.json`).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement protocol, reducer, panel and components, and Vite build to `media/`. **Step 4:** Run → PASS. Then `npm run build`, press F5 in the Extension Development Host, run "Ideation: New Project" in an empty folder, and verify the panel renders and a typed idea produces a captured card.
- [ ] **Step 5:** Commit `feat: ideation webview and panel wiring`.

---

### Task 7: Sign-off and handoff to Claude Code

**Files:**
- Create: `src/handoff/claudeMd.ts`, `src/handoff/buildMd.ts`, `src/handoff/changes.ts`, `src/handoff/Handoff.ts`
- Modify: `src/panel/PlanPanel.ts` (route `signOff`/`reopen`)
- Test: `test/handoff/*.test.ts`

**Interfaces:**
- Consumes: `Plan`, `PlanStore.signOff/reopen`, `renderDocs`.
- Produces:
  - `renderClaudeMd(plan: Plan): string`. Points to `docs/plan/*.md` and `BUILD.md`. Rules: build only accepted MVP items, treat "Later" and "Out of scope" as forbidden unless the user asks, and ask before adding scope.
  - `diffPlans(prevAcceptedIds: string[], plan: Plan): { added: Item[]; removed: Item[]; superseded: Item[] }`.
  - `renderChangeNote(date: string, d: ReturnType<typeof diffPlans>): string`, formatted as `## Plan changes (<date>)` with Added / Removed / Superseded lists.
  - `generateBuildMd(plan: Plan, queryFn, apiKey): Promise<string>`. One SDK `query` with `tools: []` and `settingSources: []`, which turns accepted MVP features plus the stack into numbered milestones (`## Milestone N: <name>`, listing feature ids and a done check). Returns the result text.
  - `Handoff.run(store, panelCtx)`. Calls `signOff` and writes the docs. Writes `CLAUDE.md`; when there is a previous sign-off, appends a change note to both `CLAUDE.md` and `BUILD.md`. Generates `BUILD.md`, opens it in an editor tab and shows a modal with Approve / Regenerate / Edit (Edit keeps the tab open and waits for "Approve" from the status-bar item). On approve, `vscode.window.createTerminal({ name: "Claude Code", cwd: root })`, then `terminal.show()` and `terminal.sendText('claude "Read CLAUDE.md and BUILD.md, then start milestone 1"')`. If `claude` isn't found, the terminal shows the error and an info message tells the user to install Claude Code.
- [ ] **Step 1: Failing tests:** `claudeMd lists doc paths and the build-only-accepted rule`; `diffPlans detects added/removed/superseded`; `changeNote empty sections omitted`; `second sign-off appends change note, first does not`; `generateBuildMd passes tools [] and returns result text` (fake queryFn).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat: sign-off and Claude Code handoff`.

---

### Task 8: Package, smoke test, end-to-end

**Files:**
- Create: `test/e2e/smoke.test.ts`, `test/e2e/runTest.ts`
- Modify: `package.json` (`test:e2e` script), `README.md` (install and usage, 10 lines)

- [ ] **Step 1:** Smoke test with `@vscode/test-electron`: the extension activates; `ideation.newProject` on a temp empty folder (name stubbed) creates `.ideation/plan.json`; a direct store mutation (accepting an item) appears in `docs/plan/FEATURES.md`.
- [ ] **Step 2:** Run `npm run test:e2e` → PASS. Run `npm test` → all PASS.
- [ ] **Step 3:** `npm run package`; install the `.vsix`; reload VS Code.
- [ ] **Step 4: Manual E2E** in a fresh empty folder, following the spec's Verification section. Steps: an interview for a toy app; an idea that contradicts an accepted one (Claude must flag it and name the id); a solid idea (Claude acknowledges and the inline Confirm appears); reject one Claude proposal, then try to make Claude re-propose it (it must refuse); park one; reload the VS Code window mid-interview (the panel rehydrates and the conversation continues); sign off; approve BUILD.md; the terminal launches `claude`. Check that `docs/plan/*.md` match the panel exactly and the rejected feature is only under "Out of scope". Then reopen, change one item, re-sign-off, and check that "Plan changes" is appended.
- [ ] **Step 5:** Commit `chore: e2e smoke test and packaging`.
