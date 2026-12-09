// Minimal hand-written stand-in for the `vscode` module. Extend as needed.
export interface SecretStorage {
  get(key: string): Promise<string | undefined>;
  store(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

type Listener<T> = (e: T) => unknown;

/** A fake event emitter: `event(listener)` subscribes, `fire(e)` returns the listeners' results. */
class FakeEmitter<T> {
  listeners = new Set<Listener<T>>();
  event = (l: Listener<T>) => {
    this.listeners.add(l);
    return { dispose: () => void this.listeners.delete(l) };
  };
  fire(e: T): Promise<unknown[]> {
    return Promise.all([...this.listeners].map((l) => l(e)));
  }
}

export class FakeWebviewPanel {
  posted: any[] = [];
  revealed = 0;
  disposed = false;
  private received = new FakeEmitter<unknown>();
  private disposeEmitter = new FakeEmitter<void>();
  readonly webview = {
    html: "",
    cspSource: "vscode-webview://fake",
    postMessage: async (m: unknown) => {
      this.posted.push(JSON.parse(JSON.stringify(m)));
      return true;
    },
    onDidReceiveMessage: this.received.event,
    asWebviewUri: (u: Uri) => Uri.parse(`vscode-webview://fake${u.fsPath}`),
  };
  onDidDispose = this.disposeEmitter.event;
  constructor(readonly viewType: string, readonly title: string, readonly showOptions: unknown, readonly options: any) {}
  reveal() {
    this.revealed++;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    void this.disposeEmitter.fire();
  }
  /** Test helper: deliver a message from the webview; resolves when handlers finish. */
  async receive(m: unknown) {
    await this.received.fire(m);
  }
  /** Number of live message listeners (for leak checks). */
  get messageListeners() {
    return this.received.listeners.size;
  }
}

export class Uri {
  private constructor(readonly fsPath: string) {}
  static file(p: string) {
    return new Uri(p.replace(/\\/g, "/"));
  }
  static parse(s: string) {
    return new Uri(s);
  }
  static joinPath(base: Uri, ...parts: string[]) {
    return new Uri([base.fsPath, ...parts].join("/"));
  }
  toString() {
    return this.fsPath;
  }
}

export enum ViewColumn {
  Active = -1,
  Beside = -2,
  One = 1,
}

export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}

export class FakeStatusBarItem {
  text = "";
  tooltip = "";
  command = "";
  shown = false;
  disposed = false;
  show() {
    this.shown = true;
  }
  dispose() {
    this.disposed = true;
  }
}

export class FakeTerminal {
  sent: string[] = [];
  shown = false;
  constructor(readonly options: { name?: string; cwd?: string }) {}
  show() {
    this.shown = true;
  }
  sendText(t: string) {
    this.sent.push(t);
  }
}

export const __test = {
  panels: [] as FakeWebviewPanel[],
  commands: new Map<string, (...args: unknown[]) => unknown>(),
  statusItems: [] as FakeStatusBarItem[],
  terminals: [] as FakeTerminal[],
  reset() {
    this.panels.length = 0;
    this.commands.clear();
    this.statusItems.length = 0;
    this.terminals.length = 0;
    workspace.workspaceFolders = undefined;
  },
};

export const window = {
  showInformationMessage: async (..._args: unknown[]): Promise<string | undefined> => undefined,
  showErrorMessage: async (..._args: unknown[]): Promise<string | undefined> => undefined,
  showInputBox: async (..._args: unknown[]): Promise<string | undefined> => undefined,
  showWarningMessage: async (..._args: unknown[]): Promise<string | undefined> => undefined,
  showTextDocument: async (..._args: unknown[]) => undefined,
  createStatusBarItem: (..._args: unknown[]) => {
    const i = new FakeStatusBarItem();
    __test.statusItems.push(i);
    return i;
  },
  createTerminal: (options: { name?: string; cwd?: string }) => {
    const t = new FakeTerminal(options);
    __test.terminals.push(t);
    return t;
  },
  createWebviewPanel: (viewType: string, title: string, showOptions: unknown, options: unknown) => {
    const p = new FakeWebviewPanel(viewType, title, showOptions, options);
    __test.panels.push(p);
    return p;
  },
};

export const workspace = {
  workspaceFolders: undefined as { uri: Uri; name: string; index: number }[] | undefined,
  openTextDocument: async (u: Uri) => ({ uri: u }),
};

export const commands = {
  registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => {
    __test.commands.set(id, cb);
    return { dispose: () => void __test.commands.delete(id) };
  },
};
