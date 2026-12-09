// Minimal hand-written stand-in for the `vscode` module. Extend as needed.
export interface SecretStorage {
  get(key: string): Promise<string | undefined>;
  store(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export const window = {
  showInformationMessage: async (..._args: unknown[]) => undefined,
  showErrorMessage: async (..._args: unknown[]) => undefined,
  showInputBox: async (..._args: unknown[]): Promise<string | undefined> => undefined,
};

export const commands = {
  registerCommand: (_id: string, _cb: (...args: unknown[]) => unknown) => ({ dispose() {} }),
};
