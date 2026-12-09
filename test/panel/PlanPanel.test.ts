import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { __test, Uri, window } from "../mocks/vscode";
import { PlanPanel, type SessionLike } from "../../src/panel/PlanPanel";
import { PlanStore } from "../../src/plan/PlanStore";
import type { SessionEvent } from "../../src/session/IdeationSession";
import { MemFs } from "../plan/memFs";
import { activate, folderHasCode } from "../../src/extension";

function fakeContext() {
  const state = new Map<string, unknown>();
  return {
    extensionUri: Uri.file("/ext"),
    subscriptions: [] as { dispose(): void }[],
    workspaceState: {
      get: (k: string) => state.get(k),
      update: async (k: string, v: unknown) => void state.set(k, v),
    },
    secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} },
  } as any;
}

function fakeSession() {
  return { start: vi.fn(), send: vi.fn(), interrupt: vi.fn(async () => {}), dispose: vi.fn() } satisfies SessionLike;
}

let store: PlanStore;
let session: ReturnType<typeof fakeSession>;
let emit: (e: SessionEvent) => void;
let factory: ReturnType<typeof vi.fn>;

async function open() {
  PlanPanel.show(fakeContext(), store, factory as any);
  const panel = __test.panels.at(-1)!;
  await panel.receive({ type: "ready" });
  panel.posted.length = 0;
  return panel;
}

beforeEach(async () => {
  __test.reset();
  store = new PlanStore("/proj", new MemFs());
  await store.create("Demo");
  session = fakeSession();
  factory = vi.fn(async (onEvent: (e: SessionEvent) => void) => {
    emit = onEvent;
    return session;
  });
});

afterEach(() => {
  PlanPanel.current?.dispose();
  vi.restoreAllMocks();
});

describe("PlanPanel", () => {
  it("on ready posts the plan and starts the session once", async () => {
    PlanPanel.show(fakeContext(), store, factory as any);
    const panel = __test.panels[0];
    expect(panel.webview.html).toContain("Content-Security-Policy");
    expect(panel.webview.html).toContain("script-src vscode-webview://fake;");
    expect(panel.webview.html).toContain("/ext/media/main.js");
    await panel.receive({ type: "ready" });
    await panel.receive({ type: "ready" });
    expect(panel.posted[0]).toEqual({ type: "plan", plan: store.get() });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(session.start).toHaveBeenCalledTimes(1);
  });

  it("decide message calls store.userDecide", async () => {
    const accepted = store.addCaptured("features", "Old", "d", "q");
    store.userDecide(accepted.id, "accepted");
    const f = store.addCaptured("features", "New", "d", "q");
    const spy = vi.spyOn(store, "userDecide");
    const panel = await open();
    await panel.receive({ type: "decide", id: f.id, status: "accepted", supersede: [accepted.id] });
    expect(spy).toHaveBeenCalledWith(f.id, "accepted", { supersede: [accepted.id] });
    expect(store.get().items.find((i) => i.id === accepted.id)?.status).toBe("superseded");
  });

  it("addItem adds a user item directly", async () => {
    const panel = await open();
    await panel.receive({ type: "addItem", section: "stack", title: "TypeScript", detail: "everywhere" });
    expect(store.get().items).toEqual([expect.objectContaining({ id: "S1", title: "TypeScript", status: "accepted" })]);
  });

  it("send calls session.send and posts busy true; turn_end and error post busy false", async () => {
    const panel = await open();
    await panel.receive({ type: "send", text: "A todo app" });
    expect(session.send).toHaveBeenCalledWith("A todo app");
    expect(panel.posted).toContainEqual({ type: "busy", busy: true });
    panel.posted.length = 0;
    emit({ kind: "assistant_text", text: "Nice" });
    emit({ kind: "turn_end" });
    expect(panel.posted).toEqual([
      { type: "event", event: { kind: "assistant_text", text: "Nice" } },
      { type: "event", event: { kind: "turn_end" } },
      { type: "busy", busy: false },
    ]);
    panel.posted.length = 0;
    emit({ kind: "error", message: "rate limited" });
    expect(panel.posted).toEqual([
      { type: "event", event: { kind: "error", message: "rate limited" } },
      { type: "busy", busy: false },
    ]);
  });

  it("store change posts plan", async () => {
    const panel = await open();
    store.addCaptured("vision", "Idea", "d", "q");
    expect(panel.posted).toEqual([{ type: "plan", plan: store.get() }]);
  });

  it("shows an error entry when no session can be made (key cancelled)", async () => {
    factory = vi.fn(async () => undefined);
    PlanPanel.show(fakeContext(), store, factory as any);
    const panel = __test.panels[0];
    await panel.receive({ type: "ready" });
    expect(panel.posted).toContainEqual({ type: "event", event: { kind: "error", message: expect.stringMatching(/API key/) } });
    expect(panel.posted.at(-1)).toEqual({ type: "busy", busy: false });
  });

  it("a retry via send followed by another ready never builds a second session", async () => {
    const sessions: ReturnType<typeof fakeSession>[] = [];
    let calls = 0;
    factory = vi.fn(async () => {
      if (calls++ === 0) return undefined; // key prompt cancelled on the first ready
      const s = fakeSession();
      sessions.push(s);
      return s;
    });
    PlanPanel.show(fakeContext(), store, factory as any);
    const panel = __test.panels[0];
    await panel.receive({ type: "ready" });
    await panel.receive({ type: "send", text: "hello" });
    await panel.receive({ type: "ready" }); // webview reload
    expect(factory).toHaveBeenCalledTimes(2);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].send).toHaveBeenCalledWith("hello");
    expect(sessions[0].start).not.toHaveBeenCalled();
    panel.dispose();
    expect(sessions[0].dispose).toHaveBeenCalled();
  });

  it("concurrent ready and send share one factory call", async () => {
    let resolve!: (s: SessionLike) => void;
    factory = vi.fn(() => new Promise<SessionLike>((r) => (resolve = r)));
    PlanPanel.show(fakeContext(), store, factory as any);
    const panel = __test.panels[0];
    const ready = panel.receive({ type: "ready" });
    const send = panel.receive({ type: "send", text: "early" });
    resolve(session);
    await Promise.all([ready, send]);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(session.send).toHaveBeenCalledWith("early");
    // send already opens the first turn (snapshot + text), so start() must not add a second one
    expect(session.start).not.toHaveBeenCalled();
  });

  it("signOff runs the handoff runner; reopen calls store.reopen", async () => {
    const handoff = vi.fn(async () => {});
    const reopen = vi.spyOn(store, "reopen").mockImplementation(() => {});
    PlanPanel.show(fakeContext(), store, factory as any, handoff);
    const panel = __test.panels.at(-1)!;
    await panel.receive({ type: "ready" });
    await panel.receive({ type: "signOff" });
    expect(handoff).toHaveBeenCalledTimes(1);
    await panel.receive({ type: "reopen" });
    expect(reopen).toHaveBeenCalled();
  });

  it("a rejecting handoff surfaces through showErrorMessage", async () => {
    const err = vi.spyOn(window, "showErrorMessage");
    PlanPanel.show(fakeContext(), store, factory as any, async () => {
      throw new Error("handoff boom");
    });
    const panel = __test.panels.at(-1)!;
    await panel.receive({ type: "ready" });
    await panel.receive({ type: "signOff" });
    expect(err).toHaveBeenCalledWith("handoff boom");
  });

  it("ignores a second signOff while one is in flight", async () => {
    const info = vi.spyOn(window, "showInformationMessage");
    let release!: () => void;
    const handoff = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(() => new Promise<void>((r) => (release = r)))
      .mockResolvedValue(undefined);
    PlanPanel.show(fakeContext(), store, factory as any, handoff);
    const panel = __test.panels.at(-1)!;
    await panel.receive({ type: "ready" });
    const first = panel.receive({ type: "signOff" });
    await panel.receive({ type: "signOff" });
    expect(handoff).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith("Sign-off already in progress");
    release();
    await first;
    await panel.receive({ type: "signOff" });
    expect(handoff).toHaveBeenCalledTimes(2);
  });

  it("closing the panel unsubscribes and disposes the session", async () => {
    const panel = await open();
    panel.dispose();
    expect(session.dispose).toHaveBeenCalled();
    expect(PlanPanel.current).toBeUndefined();
    expect(panel.messageListeners).toBe(0);
    store.addCaptured("vision", "Idea", "d", "q");
    emit({ kind: "turn_end" });
    expect(panel.posted).toEqual([]);
  });

  it("show while open reveals the same panel", async () => {
    await open();
    PlanPanel.show(fakeContext(), store, factory as any);
    expect(__test.panels).toHaveLength(1);
    expect(__test.panels[0].revealed).toBe(1);
  });
});

describe("ideation.setApiKey (#2)", () => {
  it("is contributed and registered; it overwrites the key and resets the open panel's session", async () => {
    const pkg = JSON.parse(await fs.readFile(path.join(__dirname, "..", "..", "package.json"), "utf8"));
    expect(pkg.contributes.commands).toContainEqual({ command: "ideation.setApiKey", title: "Ideation: Set API Key" });
    __test.reset();
    const ctx = fakeContext();
    const saved = new Map<string, string>([["ideation.anthropicApiKey", "sk-old"]]);
    ctx.secrets = {
      get: async (k: string) => saved.get(k),
      store: async (k: string, v: string) => void saved.set(k, v),
      delete: async (k: string) => void saved.delete(k),
    };
    activate(ctx);
    PlanPanel.show(ctx, store, factory as any);
    await __test.panels.at(-1)!.receive({ type: "ready" });
    vi.spyOn(window, "showInputBox").mockResolvedValue("sk-new");
    await __test.commands.get("ideation.setApiKey")!();
    expect(saved.get("ideation.anthropicApiKey")).toBe("sk-new");
    expect(session.dispose).toHaveBeenCalled();
    await __test.panels.at(-1)!.receive({ type: "send", text: "hi" });
    expect(factory).toHaveBeenCalledTimes(2);
  });
});

describe("ideation.newProject", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ideation-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function runNewProject() {
    __test.reset();
    const { workspace } = await import("../mocks/vscode");
    workspace.workspaceFolders = [{ uri: Uri.file(dir), name: "w", index: 0 }];
    activate(fakeContext());
    await __test.commands.get("ideation.newProject")!();
  }

  it("newProject refuses folder containing package.json", async () => {
    await fs.writeFile(path.join(dir, "package.json"), "{}");
    const err = vi.spyOn(window, "showErrorMessage");
    const ask = vi.spyOn(window, "showInputBox");
    await runNewProject();
    expect(err).toHaveBeenCalledWith("Ideation starts new projects; this folder already has code");
    expect(ask).not.toHaveBeenCalled();
    expect(__test.panels).toHaveLength(0);
  });

  it("newProject offers to open an existing plan instead of checking for code", async () => {
    await fs.mkdir(path.join(dir, ".ideation"));
    await fs.writeFile(path.join(dir, ".ideation", "plan.json"), "{}");
    await fs.writeFile(path.join(dir, "package.json"), "{}");
    const info = vi.spyOn(window, "showInformationMessage").mockResolvedValue(undefined);
    const err = vi.spyOn(window, "showErrorMessage");
    await runNewProject();
    expect(info).toHaveBeenCalledWith("This folder already has an ideation plan.", "Open Plan");
    expect(err).not.toHaveBeenCalled();
  });

  it("newProject in an empty folder creates the plan and opens the panel", async () => {
    await fs.mkdir(path.join(dir, ".git"));
    vi.spyOn(window, "showInputBox").mockResolvedValue("Todo");
    await runNewProject();
    const saved = JSON.parse(await fs.readFile(path.join(dir, ".ideation", "plan.json"), "utf8"));
    expect(saved.projectName).toBe("Todo");
    expect(__test.panels).toHaveLength(1);
    // docs/plan is rendered from the store's change events
    await vi.waitFor(() => fs.access(path.join(dir, "docs", "plan", "PROJECT.md")));
  });

  it("folderHasCode checks only top-level code markers", async () => {
    expect(await folderHasCode(dir)).toBe(false);
    await fs.mkdir(path.join(dir, "docs", "src"), { recursive: true });
    await fs.writeFile(path.join(dir, ".eslintrc"), "");
    expect(await folderHasCode(dir)).toBe(false);
    await fs.writeFile(path.join(dir, "main.py"), "");
    expect(await folderHasCode(dir)).toBe(true);
    await fs.rm(path.join(dir, "main.py"));
    await fs.mkdir(path.join(dir, "src"));
    expect(await folderHasCode(dir)).toBe(true);
  });
});
