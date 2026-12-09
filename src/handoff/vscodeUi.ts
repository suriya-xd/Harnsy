import * as vscode from "vscode";
import { beginApproval, cancelApproval } from "./approval";
import type { HandoffUi } from "./Handoff";

export const APPROVE_COMMAND = "ideation.approveBuildMd";

/** The real VS Code implementation of HandoffUi. */
export function vscodeUi(): HandoffUi {
  return {
    async confirmSignOff() {
      const pick = await vscode.window.showWarningMessage(
        "Sign off the plan? It will be frozen and handed to Claude Code.",
        { modal: true },
        "Sign off",
      );
      return pick === "Sign off";
    },
    async reviewBuildMd(path) {
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(path)));
      const pick = await vscode.window.showInformationMessage(
        "Review BUILD.md. Approve to start Claude Code.",
        { modal: true },
        "Approve",
        "Regenerate",
        "Edit",
      );
      return pick === "Approve" ? "approve" : pick === "Regenerate" ? "regenerate" : pick === "Edit" ? "edit" : undefined;
    },
    async waitForApproval() {
      const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
      item.text = "$(check) Approve BUILD.md";
      item.tooltip = "Approve BUILD.md and start Claude Code";
      item.command = APPROVE_COMMAND;
      item.show();
      const result = beginApproval();
      // Dismissing the toast (undefined) or choosing Cancel ends the wait.
      void vscode.window
        .showInformationMessage("Edit BUILD.md, then click 'Approve BUILD.md' in the status bar.", "Cancel")
        .then(() => cancelApproval());
      try {
        return await result;
      } finally {
        item.dispose();
      }
    },
    launchClaude(root) {
      const terminal = vscode.window.createTerminal({ name: "Claude Code", cwd: root });
      terminal.show();
      terminal.sendText('claude "Read CLAUDE.md and BUILD.md, then start milestone 1"');
      void vscode.window.showInformationMessage(
        "If the terminal says 'claude' is not found, install Claude Code and run it there.",
      );
    },
    info: (m) => void vscode.window.showInformationMessage(m),
    error: (m) => void vscode.window.showErrorMessage(m),
  };
}
