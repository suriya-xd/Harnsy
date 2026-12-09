import type * as vscode from "vscode";

export const API_KEY_SECRET = "ideation.anthropicApiKey";

/** Returns the stored API key, or prompts, stores and returns it. Undefined if cancelled. */
export async function getApiKey(
  secrets: vscode.SecretStorage,
  prompt: () => Promise<string | undefined>,
): Promise<string | undefined> {
  const stored = await secrets.get(API_KEY_SECRET);
  if (stored) return stored;
  const entered = await prompt();
  if (!entered) return undefined;
  await secrets.store(API_KEY_SECRET, entered);
  return entered;
}
