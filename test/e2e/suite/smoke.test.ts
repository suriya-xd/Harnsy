import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

interface Exports {
  storeFor(root: string): {
    addUserItemDirect(section: string, title: string, detail: string): unknown;
    flush(): Promise<void>;
  };
}

async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return check();
}

suite("Ideation smoke", () => {
  test("activates, creates a plan, writes docs", async () => {
    const ext = vscode.extensions.getExtension<Exports>("local.ideation-harness");
    assert.ok(ext, "extension not found");
    await ext.activate();
    assert.ok(ext.isActive);

    const root = vscode.workspace.workspaceFolders![0].uri.fsPath;

    // Stub the name prompt; no chat message is ever sent, so no API call happens.
    const win = vscode.window as unknown as { showInputBox: unknown };
    const original = win.showInputBox;
    win.showInputBox = async () => "Smoke Project";
    try {
      await vscode.commands.executeCommand("ideation.newProject");
    } finally {
      win.showInputBox = original;
    }

    const planJson = path.join(root, ".ideation", "plan.json");
    assert.ok(await waitFor(() => fs.existsSync(planJson), 5000), "plan.json not created");

    const store = ext.exports.storeFor(root);
    store.addUserItemDirect("features", "Smoke feature", "detail");
    await store.flush();

    const features = path.join(root, "docs", "plan", "FEATURES.md");
    const ok = await waitFor(
      () => fs.existsSync(features) && fs.readFileSync(features, "utf8").includes("Smoke feature"),
      5000,
    );
    assert.ok(ok, "FEATURES.md does not contain the smoke feature");
  });
});
