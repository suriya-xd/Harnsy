import * as vscode from "vscode";
import type { HandoffUi } from "./Handoff";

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
    waitForApproval() {
      return new Promise<boolean>((resolve) => {
        const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
        const cmd = "ideation.approveBuildMd";
        const done = (v: boolean) => {
          sub.dispose();
          item.dispose();
          resolve(v);
        };
        const sub = vscode.commands.registerCommand(cmd, () => done(true));
        item.text = "$(check) Approve BUILD.md";
        item.tooltip = "Approve BUILD.md and start Claude Code";
        item.command = cmd;
        item.show();
        void vscode.window
          .showInformationMessage("Edit BUILD.md, then click 'Approve BUILD.md' in the status bar.", "Cancel")
          .then((p) => {
            if (p === "Cancel") done(false);
          });
      });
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
