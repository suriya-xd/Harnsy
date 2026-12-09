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

/** Always prompts; stores and returns the new key. Undefined (old key kept) if cancelled. */
export async function setApiKey(
  secrets: vscode.SecretStorage,
  prompt: () => Promise<string | undefined>,
): Promise<string | undefined> {
  const entered = (await prompt())?.trim();
  if (!entered) return undefined;
  await secrets.store(API_KEY_SECRET, entered);
  return entered;
}

/** Forgets the stored key (e.g. after Anthropic rejected it), so the next use prompts again. */
export async function clearApiKey(secrets: vscode.SecretStorage): Promise<void> {
  await secrets.delete(API_KEY_SECRET);
}
