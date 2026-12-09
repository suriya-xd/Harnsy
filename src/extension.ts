import * as nodeFs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { getApiKey, setApiKey } from "./auth";
import { PlanPanel, type HandoffRunner, type SessionFactory } from "./panel/PlanPanel";
import { generateBuildMd, type BuildSdk } from "./handoff/buildMd";
import { approveExisting, runHandoff } from "./handoff/Handoff";
import { approve } from "./handoff/approval";
import { APPROVE_COMMAND, vscodeUi } from "./handoff/vscodeUi";
import { PlanLoadError, PlanStore } from "./plan/PlanStore";
import { writeDocs } from "./plan/writeDocs";
import type { Plan } from "./plan/types";
import { IdeationSession, type SessionSdk } from "./session/IdeationSession";

// SDK packaging notes (verified by inspection, Windows x64, SDK 0.3.337):
// - The SDK is ESM-only, so it is loaded with a dynamic import() and kept
//   `external` in esbuild; it ships unbundled in the .vsix node_modules.
// - It spawns a native Claude Code binary supplied by the optional sibling
//   package @anthropic-ai/claude-agent-sdk-win32-x64 (claude.exe), resolved
//   from the SDK's own location, so pathToClaudeCodeExecutable should not be
//   needed as long as that package is in the .vsix. If spawning fails from an
//   installed .vsix, set pathToClaudeCodeExecutable to that claude.exe.
// - A .vsix built on one OS only contains that platform's binary.
// - Live "pong" check from an installed .vsix is still to be done by hand.

async function promptForKey(): Promise<string | undefined> {
  return vscode.window.showInputBox({
    prompt: "Anthropic API key",
    password: true,
    ignoreFocusOut: true,
  });
}

async function sdkCheck(context: vscode.ExtensionContext): Promise<void> {
  const key = await getApiKey(context.secrets, promptForKey);
  if (!key) return;
  try {
    const { query } = await import("@anthropic-ai/claude-agent-sdk");
    const stream = query({
      prompt: "Reply with exactly: pong",
      options: {
        model: "claude-opus-5-5",
        tools: [],
        settingSources: [],
        env: { ...process.env, ANTHROPIC_API_KEY: key },
      },
    });
    for await (const msg of stream) {
      if (msg.type !== "result") continue;
      if (msg.subtype === "success") {
        void vscode.window.showInformationMessage(`SDK check: ${msg.result}`);
      } else {
        void vscode.window.showErrorMessage(`SDK check failed: ${msg.errors.join("; ")}`);
      }
    }
  } catch (err) {
    void vscode.window.showErrorMessage(
      `SDK check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

const SESSION_KEY = "ideation.sessionId";
const HAS_CODE = "Ideation starts new projects; this folder already has code";

/** One store per workspace root, shared by every panel opened on that root. */
const stores = new Map<string, PlanStore>();

function storeFor(root: string): PlanStore {
  let store = stores.get(root);
  if (!store) {
    store = new PlanStore(root);
    store.onDidChange(docsWriter(root));
    store.onWriteError(
      (e) => void vscode.window.showErrorMessage(`Could not save .ideation/plan.json: ${e.message}. Your latest change is only in memory.`),
    );
    stores.set(root, store);
  }
  return store;
}

/** Re-renders docs/plan on every change; writes are serialised and coalesced to the latest plan. */
function docsWriter(root: string): (plan: Plan) => void {
  let running = false;
  let pending: Plan | undefined;
  const drain = async () => {
    running = true;
    while (pending) {
      const plan = structuredClone(pending);
      pending = undefined;
      try {
        await writeDocs(root, plan);
      } catch (e) {
        void vscode.window.showErrorMessage(`Could not write plan docs: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    running = false;
  };
  return (plan) => {
    pending = plan;
    if (!running) void drain();
  };
}

/** True if the folder's top level holds code: package.json, src/, *.py, go.mod or Cargo.toml. */
export async function folderHasCode(dir: string): Promise<boolean> {
  const entries = await nodeFs.readdir(dir, { withFileTypes: true });
  return entries.some((e) =>
    e.isDirectory()
      ? e.name === "src"
      : e.name === "package.json" || e.name === "go.mod" || e.name === "Cargo.toml" || e.name.endsWith(".py"),
  );
}

async function exists(p: string): Promise<boolean> {
  try {
    await nodeFs.access(p);
    return true;
  } catch {
    return false;
  }
}

function workspaceRoot(): string | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) void vscode.window.showErrorMessage("Open a folder first: ideation works inside a workspace folder.");
  return folder?.uri.fsPath;
}

function sessionFactory(context: vscode.ExtensionContext, store: PlanStore, root: string): SessionFactory {
  return async (onEvent) => {
    const apiKey = await getApiKey(context.secrets, promptForKey);
    if (!apiKey) return undefined;
    const sdk = (await import("@anthropic-ai/claude-agent-sdk")) as unknown as SessionSdk;
    return new IdeationSession({
      sdk,
      store,
      apiKey,
      cwd: root,
      resumeId: context.workspaceState.get<string>(SESSION_KEY),
      onEvent,
      onSessionId: (id) => void context.workspaceState.update(SESSION_KEY, id),
      onSessionReset: () => void context.workspaceState.update(SESSION_KEY, undefined),
    });
  };
}

function handoffRunner(context: vscode.ExtensionContext, store: PlanStore, root: string): HandoffRunner {
  return () =>
    runHandoff({
      root,
      store,
      ui: vscodeUi(),
      generateBuildMd: async (plan) => {
        const apiKey = await getApiKey(context.secrets, promptForKey);
        if (!apiKey) throw new Error("an Anthropic API key is required");
        const sdk = (await import("@anthropic-ai/claude-agent-sdk")) as unknown as BuildSdk;
        return generateBuildMd(plan, sdk, apiKey);
      },
    });
}

async function openPlan(context: vscode.ExtensionContext): Promise<void> {
  const root = workspaceRoot();
  if (!root) return;
  const store = storeFor(root);
  if (PlanPanel.current?.store !== store) {
    try {
      await store.load();
    } catch (e) {
      void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
      if (!(e instanceof PlanLoadError)) console.error(e);
      return;
    }
  }
  PlanPanel.show(context, store, sessionFactory(context, store, root), handoffRunner(context, store, root));
}

async function newProject(context: vscode.ExtensionContext): Promise<void> {
  const root = workspaceRoot();
  if (!root) return;
  if (await exists(path.join(root, ".ideation", "plan.json"))) {
    const open = await vscode.window.showInformationMessage("This folder already has an ideation plan.", "Open Plan");
    if (open === "Open Plan") await openPlan(context);
    return;
  }
  if (await folderHasCode(root)) {
    void vscode.window.showErrorMessage(HAS_CODE);
    return;
  }
  const name = (await vscode.window.showInputBox({ prompt: "Project name", ignoreFocusOut: true }))?.trim();
  if (!name) return;
  const store = storeFor(root);
  try {
    await store.create(name);
  } catch (e) {
    void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    return;
  }
  // A new project must not resume an older project's conversation.
  await context.workspaceState.update(SESSION_KEY, undefined);
  PlanPanel.show(context, store, sessionFactory(context, store, root), handoffRunner(context, store, root));
}

/** Resolves a pending BUILD.md wait, or, with none pending, starts the build if the plan is signed off. */
async function approveCommand(): Promise<void> {
  if (approve()) return;
  const root = workspaceRoot();
  if (!root) return;
  const store = storeFor(root);
  try {
    store.get();
  } catch {
    try {
      await store.load(); // e.g. after a restart, before the panel was opened
    } catch (e) {
      void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
      return;
    }
  }
  await approveExisting({ root, store, ui: vscodeUi() });
}

/** "Ideation: Set API Key": re-prompts and overwrites the stored key; the open panel's next message uses it. */
async function setKeyCommand(context: vscode.ExtensionContext): Promise<void> {
  const key = await setApiKey(context.secrets, promptForKey);
  if (!key) return;
  PlanPanel.current?.resetSession();
  void vscode.window.showInformationMessage("Anthropic API key saved.");
}

/** Returns a test accessor for the e2e smoke test. */
export function activate(context: vscode.ExtensionContext): { storeFor: typeof storeFor } {
  context.subscriptions.push(
    vscode.commands.registerCommand("ideation.sdkCheck", () => sdkCheck(context)),
    vscode.commands.registerCommand("ideation.newProject", () => newProject(context)),
    vscode.commands.registerCommand(APPROVE_COMMAND, () => approveCommand()),
    vscode.commands.registerCommand("ideation.openPlan", () => openPlan(context)),
    vscode.commands.registerCommand("ideation.setApiKey", () => setKeyCommand(context)),
  );
  return { storeFor };
}

export function deactivate(): void {
  PlanPanel.current?.dispose();
}
