import { describe, it, expect, vi } from "vitest";
import type * as vscode from "vscode";
import { clearApiKey, getApiKey, setApiKey } from "../src/auth";

function memorySecrets(initial: Record<string, string> = {}): vscode.SecretStorage {
  const map = new Map(Object.entries(initial));
  return {
    get: async (k: string) => map.get(k),
    store: async (k: string, v: string) => void map.set(k, v),
    delete: async (k: string) => void map.delete(k),
    onDidChange: () => ({ dispose() {} }),
  } as unknown as vscode.SecretStorage;
}

describe("getApiKey", () => {
  it("returns stored key without prompting", async () => {
    const secrets = memorySecrets({ "ideation.anthropicApiKey": "sk-stored" });
    const prompt = vi.fn(async () => "sk-new");
    expect(await getApiKey(secrets, prompt)).toBe("sk-stored");
    expect(prompt).not.toHaveBeenCalled();
  });

  it("prompts, stores and returns when none stored", async () => {
    const secrets = memorySecrets();
    const prompt = vi.fn(async () => "sk-new");
    expect(await getApiKey(secrets, prompt)).toBe("sk-new");
    expect(prompt).toHaveBeenCalledOnce();
    expect(await secrets.get("ideation.anthropicApiKey")).toBe("sk-new");
  });

  it("returns undefined and stores nothing when prompt cancelled", async () => {
    const secrets = memorySecrets();
    expect(await getApiKey(secrets, async () => undefined)).toBeUndefined();
    expect(await secrets.get("ideation.anthropicApiKey")).toBeUndefined();
  });
});

describe("setApiKey / clearApiKey (#2)", () => {
  it("setApiKey always prompts and overwrites the stored key", async () => {
    const secrets = memorySecrets({ "ideation.anthropicApiKey": "sk-old" });
    expect(await setApiKey(secrets, async () => "sk-new")).toBe("sk-new");
    expect(await secrets.get("ideation.anthropicApiKey")).toBe("sk-new");
  });
  it("setApiKey keeps the old key when the prompt is cancelled", async () => {
    const secrets = memorySecrets({ "ideation.anthropicApiKey": "sk-old" });
    expect(await setApiKey(secrets, async () => undefined)).toBeUndefined();
    expect(await secrets.get("ideation.anthropicApiKey")).toBe("sk-old");
  });
  it("clearApiKey deletes it so the next getApiKey prompts", async () => {
    const secrets = memorySecrets({ "ideation.anthropicApiKey": "sk-bad" });
    await clearApiKey(secrets);
    const prompt = vi.fn(async () => "sk-good");
    expect(await getApiKey(secrets, prompt)).toBe("sk-good");
    expect(prompt).toHaveBeenCalledOnce();
  });
});
