import * as vscode from "vscode";
import { clearApiKey } from "../auth";
import { cancelApproval } from "../handoff/approval";
import type { PlanStore } from "../plan/PlanStore";
import type { Section } from "../plan/types";
import type { HostToWebview, WebviewToHost } from "../protocol";
import type { SessionEvent } from "../session/IdeationSession";
import { UserChangeTracker } from "./planChanges";

export interface SessionLike {
  start(): void;
  send(text: string): void;
  interrupt(): Promise<void>;
  dispose(): void;
}

/** Runs sign-off and the handoff to Claude Code; supplied by the extension. */
export type HandoffRunner = () => Promise<void>;

/** Builds a session; resolves undefined when it cannot (e.g. the API key prompt was cancelled). */
export type SessionFactory = (onEvent: (e: SessionEvent) => void) => Promise<SessionLike | undefined>;

const SECTIONS: Section[] = ["vision", "users", "features", "stack", "design", "decisions"];
const DECISIONS = ["accepted", "rejected", "parked"];
const PRIORITIES = ["mvp", "later"];
const NO_SESSION = "Could not start Claude: an Anthropic API key is required. Send a message to try again.";
const BAD_KEY =
  'Anthropic rejected the API key, so it has been cleared. Send your message again to enter a new key, or run "Ideation: Set API Key".';
const SIGNED_OFF = "Plan is signed off — Reopen ideation to change it.";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The single ideation webview panel. All plan mutations from the UI go through here. */
export class PlanPanel {
  static current: PlanPanel | undefined;

  static show(
    context: vscode.ExtensionContext,
    store: PlanStore,
    sessionFactory: SessionFactory,
    handoff?: HandoffRunner,
  ): PlanPanel {
    const cur = PlanPanel.current;
    if (cur && cur.store === store) {
      cur.panel.reveal(vscode.ViewColumn.Beside);
      return cur;
    }
    cur?.dispose();
    const media = vscode.Uri.joinPath(context.extensionUri, "media");
    const panel = vscode.window.createWebviewPanel(
      "ideation.plan",
      "Ideation",
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] },
    );
    PlanPanel.current = new PlanPanel(panel, media, context.secrets, store, sessionFactory, handoff);
    return PlanPanel.current;
  }

  private session: SessionLike | undefined;
  /** In-flight factory call; shared so concurrent callers never build two sessions. */
  private pending: Promise<SessionLike | undefined> | undefined;
  /** True once ready has run its one start attempt. */
  private readySeen = false;
  /** True once a turn was opened via start() or send(). */
  private turnOpened = false;
  private busy = false;
  private signingOff = false;
  private disposed = false;
  private readonly disposables: { dispose(): void }[] = [];
  /** What Claude has been told about the user's clicks. */
  private readonly changes: UserChangeTracker;

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    media: vscode.Uri,
    private readonly secrets: vscode.SecretStorage,
    readonly store: PlanStore,
    private readonly sessionFactory: SessionFactory,
    private readonly handoff?: HandoffRunner,
  ) {
    panel.webview.html = html(panel.webview, media);
    this.changes = new UserChangeTracker(store.get());
    const unsubscribe = store.onDidChange((plan) => this.post({ type: "plan", plan }));
    this.disposables.push(
      { dispose: unsubscribe },
      panel.webview.onDidReceiveMessage((m: WebviewToHost) => this.handle(m)),
      panel.onDidDispose(() => this.dispose()),
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (PlanPanel.current === this) PlanPanel.current = undefined;
    for (const d of this.disposables.splice(0)) d.dispose();
    this.session?.dispose();
    this.session = undefined;
    this.panel.dispose();
  }

  /** Drops the current session (e.g. after the API key changed); the next send builds a new one. */
  resetSession(): void {
    this.session?.dispose();
    this.session = undefined;
    if (this.busy) this.setBusy(false);
  }

  private post(msg: HostToWebview): void {
    if (!this.disposed) void this.panel.webview.postMessage(msg);
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.post({ type: "busy", busy });
  }

  private onEvent = (event: SessionEvent): void => {
    if (this.disposed) return;
    if (event.kind === "error" && event.code === "auth") {
      // The stored key is bad: forget it and the session holding it, so the next send re-prompts.
      void clearApiKey(this.secrets).catch(() => {});
      this.session?.dispose();
      this.session = undefined;
      event = { kind: "error", message: BAD_KEY, code: "auth" };
    }
    this.post({ type: "event", event });
    if (event.kind === "turn_end" || event.kind === "error") {
      this.changes.turnEnded(this.store.get());
      this.setBusy(false);
    }
  };

  /** Applies a user-side store mutation and records it for Claude's next message. */
  private userChange(mutate: () => void): void {
    this.changes.record(() => this.store.get(), mutate);
  }

  private async handle(m: WebviewToHost): Promise<void> {
    try {
      switch (m?.type) {
        case "ready":
          this.post({ type: "plan", plan: this.store.get() });
          this.post({ type: "busy", busy: this.busy });
          if (this.readySeen) return;
          this.readySeen = true;
          return this.startSession();
        case "send":
          if (typeof m.text !== "string" || !m.text.trim()) return;
          return this.send(m.text);
        case "interrupt":
          // The session drops the interrupted turn's leftovers, so the turn is closed here.
          await this.session?.interrupt();
          return this.onEvent({ kind: "turn_end" });
        case "decide":
          if (!DECISIONS.includes(m.status)) throw new Error(`Unknown decision ${String(m.status)}`);
          return this.userChange(() =>
            this.store.userDecide(String(m.id), m.status, m.supersede ? { supersede: m.supersede.map(String) } : {}),
          );
        case "setPriority":
          if (!PRIORITIES.includes(m.priority)) throw new Error(`Unknown priority ${String(m.priority)}`);
          return this.userChange(() => this.store.userSetPriority(String(m.id), m.priority));
        case "restore":
          return this.userChange(() => this.store.userRestore(String(m.id)));
        case "addItem": {
          if (!SECTIONS.includes(m.section)) throw new Error(`Unknown section ${String(m.section)}`);
          const title = String(m.title ?? "").trim();
          const detail = String(m.detail ?? "").trim();
          if (!title) throw new Error("An item needs a title");
          if (m.priority !== undefined && !PRIORITIES.includes(m.priority)) throw new Error(`Unknown priority ${String(m.priority)}`);
          if (m.section === "features" && (!detail || !m.priority)) {
            throw new Error("A feature needs a detail (acceptance criterion) and a priority (MVP or Later)");
          }
          return this.userChange(() => void this.store.addUserItemDirect(m.section, title, detail, m.priority));
        }
        case "signOff":
          if (!this.handoff) throw new Error("Sign-off is not available");
          if (this.signingOff) {
            void vscode.window.showInformationMessage("Sign-off already in progress");
            return;
          }
          this.signingOff = true;
          try {
            await this.handoff();
          } finally {
            this.signingOff = false;
          }
          return;
        case "reopen":
          cancelApproval();
          this.store.reopen();
          return this.changes.note("plan reopened by you after sign-off (stage review)");
      }
    } catch (e) {
      void vscode.window.showErrorMessage(errText(e));
    }
  }

  /** On the first ready only: get the session and open the interview, unless a send already did. */
  private async startSession(): Promise<void> {
    if (this.store.get().stage === "signed_off") return; // nothing to interview about; no paid turn
    const session = await this.ensureSession();
    if (!session || this.turnOpened) return;
    this.turnOpened = true;
    this.setBusy(true);
    session.start();
  }

  private async send(text: string): Promise<void> {
    if (this.store.get().stage === "signed_off") {
      this.post({ type: "event", event: { kind: "error", message: SIGNED_OFF } });
      return;
    }
    // send() opens a turn itself (snapshot + text), so a pending start() must not add another.
    this.turnOpened = true;
    this.setBusy(true);
    // A missing session (e.g. key prompt cancelled earlier) is retried here.
    const session = await this.ensureSession();
    if (!session) return;
    const prefix = this.changes.takePrefix(this.store.get());
    session.send(prefix ? `${prefix}\n\n${text}` : text);
  }

  /** The panel's one session: reuses the live one or the in-flight factory call. */
  private ensureSession(): Promise<SessionLike | undefined> {
    if (this.session) return Promise.resolve(this.session);
    this.pending ??= this.makeSession().finally(() => (this.pending = undefined));
    return this.pending;
  }

  private async makeSession(): Promise<SessionLike | undefined> {
    let session: SessionLike | undefined;
    try {
      session = await this.sessionFactory(this.onEvent);
    } catch (e) {
      this.onEvent({ kind: "error", message: `Could not start Claude: ${errText(e)}` });
      return undefined;
    }
    if (this.disposed) {
      session?.dispose();
      return undefined;
    }
    if (!session) {
      this.onEvent({ kind: "error", message: NO_SESSION });
      return undefined;
    }
    this.session = session;
    return session;
  }
}

function html(webview: vscode.Webview, media: vscode.Uri): string {
  const js = webview.asWebviewUri(vscode.Uri.joinPath(media, "main.js"));
  const css = webview.asWebviewUri(vscode.Uri.joinPath(media, "main.css"));
  const csp =
    `default-src 'none'; style-src ${webview.cspSource}; ` +
    `script-src ${webview.cspSource}; img-src ${webview.cspSource} data:;`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
<title>Ideation</title>
</head>
<body>
<div id="root"></div>
<script type="module" src="${js}"></script>
</body>
</html>`;
}
