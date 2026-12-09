import * as vscode from "vscode";
import { getApiKey } from "./auth";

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

export function activate(context: vscode.ExtensionContext): void {
  const stub = (name: string) => () =>
    void vscode.window.showInformationMessage(`${name}: not implemented yet`);
  context.subscriptions.push(
    vscode.commands.registerCommand("ideation.sdkCheck", () => sdkCheck(context)),
    vscode.commands.registerCommand("ideation.newProject", stub("New Project")),
    vscode.commands.registerCommand("ideation.openPlan", stub("Open Plan")),
  );
}

export function deactivate(): void {}
