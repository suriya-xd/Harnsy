import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as nodeFs from "node:fs/promises";
import * as os from "node:os";
import * as nodePath from "node:path";
import { __test, Uri, window, workspace } from "../mocks/vscode";
import { activate } from "../../src/extension";
import { vscodeUi, APPROVE_COMMAND } from "../../src/handoff/vscodeUi";
import { PlanStore } from "../../src/plan/PlanStore";
import type { Plan } from "../../src/plan/types";
import { MemFs } from "../plan/memFs";
import { renderClaudeMd } from "../../src/handoff/claudeMd";
import { changeNotes, diffPlans, renderChangeNote } from "../../src/handoff/changes";
import { generateBuildMd } from "../../src/handoff/buildMd";
import { beginApproval, approve, cancelApproval } from "../../src/handoff/approval";
import { approveExisting, runHandoff, START_PROMPT, UPDATE_PROMPT, type HandoffUi } from "../../src/handoff/Handoff";

const ROOT = "/proj";
let fs: MemFs;
let store: PlanStore;

beforeEach(async () => {
  fs = new MemFs();
  store = new PlanStore(ROOT, fs);
  await store.create("Demo");
});

function accept(section: Parameters<PlanStore["addProposed"]>[0], title: string, prio?: "mvp") {
  const it = store.addProposed(section, title, "detail", prio);
  store.userDecide(it.id, "accepted");
  return it;
}
const toReview = () => (store.get().stage = "review");

function fakeUi(over: Partial<Record<keyof HandoffUi, any>> = {}) {
  return {
    confirmSignOff: vi.fn(async () => true),
    reviewBuildMd: vi.fn(async () => "approve" as const),
    waitForApproval: vi.fn(async () => true),
    launchClaude: vi.fn(),
    planUpdated: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    ...over,
  } satisfies HandoffUi;
}

describe("claudeMd", () => {
  it("lists doc paths and the build-only-accepted rule", () => {
    const md = renderClaudeMd(store.get());
    for (const p of ["BUILD.md", "docs/plan/FEATURES.md", "docs/plan/TECH_STACK.md", "docs/plan/PROJECT.md"]) expect(md).toContain(p);
    expect(md).toMatch(/only the accepted MVP/);
    expect(md).toMatch(/"Later" and "Out of scope"/);
    expect(md).toMatch(/Ask the user before adding/);
  });
});

describe("diffPlans", () => {
  it("detects added/removed/superseded", () => {
    const a = accept("features", "A", "mvp");
    const b = accept("features", "B", "mvp");
    const c = accept("features", "C", "mvp");
    const prev = [a.id, b.id, c.id];
    const d = store.addProposed("features", "D", "detail", "mvp");
    store.userDecide(a.id, "rejected");
    store.userDecide(b.id, "parked");
    store.userDecide(d.id, "accepted", { supersede: [c.id] });
    const next = store.get().items.filter((i) => i.status === "accepted").map((i) => i.id);
    const diff = diffPlans(prev, next, store.get());
    expect(diff.added.map((i) => i.id)).toEqual([d.id]);
    expect(diff.removed.map((i) => i.id)).toEqual([a.id, b.id]);
    expect(diff.superseded.map((i) => i.id)).toEqual([c.id]);
  });
});

describe("renderChangeNote", () => {
  it("omits empty sections", () => {
    const a = accept("features", "A", "mvp");
    const note = renderChangeNote("2026-12-09", { added: [a], removed: [], superseded: [] });
    expect(note).toContain("## Plan changes (2026-12-09)");
    expect(note).toContain("Added");
    expect(note).not.toContain("Removed");
    expect(note).not.toContain("Superseded");
    expect(renderChangeNote("2026-12-09", { added: [], removed: [], superseded: [] })).toBe("");
  });
});

describe("generateBuildMd", () => {
  it("passes tools [] and returns result text", async () => {
    accept("features", "Login", "mvp");
    accept("stack", "TypeScript");
    const query = vi.fn((_p: any) =>
      (async function* () {
        yield { type: "assistant" };
        yield { type: "result", subtype: "success", result: "## Milestone 1: Setup\nDone when: ok" };
      })(),
    );
    const out = await generateBuildMd(store.get(), { query }, "sk-key");
    const { prompt, options } = query.mock.calls[0][0];
    expect(options.tools).toEqual([]);
    expect(options.settingSources).toEqual([]);
    expect(options.model).toBe("claude-opus-5-5");
    expect(options.env.ANTHROPIC_API_KEY).toBe("sk-key");
    expect(prompt).toContain("F1 Login");
    expect(prompt).toContain("TypeScript");
    expect(out).toContain("## Milestone 1: Setup");
  });
  it("throws on an error result", async () => {
    const query = () =>
      (async function* () {
        yield { type: "result", subtype: "error_during_execution", errors: ["boom"] };
      })();
    await expect(generateBuildMd(store.get(), { query }, "k")).rejects.toThrow(/boom/);
  });
});

describe("runHandoff", () => {
  const gen = () => vi.fn(async (_p: Plan) => "## Milestone 1: Setup\nDone when: ok\n");
  const run = (ui: HandoffUi, generateBuildMd = gen()) => runHandoff({ root: ROOT, store, fs, generateBuildMd, ui });

  beforeEach(() => {
    accept("features", "Login", "mvp");
    toReview();
  });

  it("confirm false changes nothing", async () => {
    const ui = fakeUi({ confirmSignOff: vi.fn(async () => false) });
    const g = gen();
    await run(ui, g);
    expect(store.get().stage).toBe("review");
    expect(g).not.toHaveBeenCalled();
    expect(fs.files.has("/proj/CLAUDE.md")).toBe(false);
  });

  it("approve launches claude with root and writes docs", async () => {
    const ui = fakeUi();
    await run(ui);
    expect(ui.launchClaude).toHaveBeenCalledWith(ROOT, START_PROMPT);
    expect(ui.planUpdated).not.toHaveBeenCalled();
    expect(store.get().stage).toBe("signed_off");
    expect(fs.files.get("/proj/CLAUDE.md")).toContain("BUILD.md");
    expect(fs.files.get("/proj/BUILD.md")).toContain("## Milestone 1");
    expect(fs.files.has("/proj/docs/plan/FEATURES.md")).toBe(true);
    expect(fs.files.get("/proj/CLAUDE.md")).not.toContain("## Plan changes (");
  });

  it("regenerate then approve generates twice", async () => {
    const ui = fakeUi({ reviewBuildMd: vi.fn().mockResolvedValueOnce("regenerate").mockResolvedValueOnce("approve") });
    const g = gen();
    await run(ui, g);
    expect(g).toHaveBeenCalledTimes(2);
    expect(ui.launchClaude).toHaveBeenCalledTimes(1);
  });

  it("edit waits for approval then launches", async () => {
    const ui = fakeUi({ reviewBuildMd: vi.fn(async () => "edit") });
    await run(ui);
    expect(ui.waitForApproval).toHaveBeenCalled();
    expect(ui.launchClaude).toHaveBeenCalledWith(ROOT, START_PROMPT);
  });

  it("dismissed review also waits for approval", async () => {
    const ui = fakeUi({ reviewBuildMd: vi.fn(async () => undefined) });
    await run(ui);
    expect(ui.waitForApproval).toHaveBeenCalled();
    expect(ui.launchClaude).toHaveBeenCalled();
  });

  it("cancelled approval: no launch, stays signed off", async () => {
    const ui = fakeUi({ reviewBuildMd: vi.fn(async () => "edit"), waitForApproval: vi.fn(async () => false) });
    await run(ui);
    expect(ui.launchClaude).not.toHaveBeenCalled();
    expect(store.get().stage).toBe("signed_off");
    expect(fs.files.has("/proj/BUILD.md")).toBe(true);
    expect(ui.info).toHaveBeenCalledWith(expect.stringMatching(/Ideation: Approve BUILD\.md/));
  });

  it("generation failure shows error, keeps CLAUDE.md, no launch", async () => {
    const ui = fakeUi();
    await run(ui, vi.fn(async () => { throw new Error("api down"); }));
    expect(ui.error).toHaveBeenCalledWith(expect.stringContaining("api down"));
    expect(ui.launchClaude).not.toHaveBeenCalled();
    expect(fs.files.has("/proj/CLAUDE.md")).toBe(true);
    expect(store.get().stage).toBe("signed_off");
  });

  it("second sign-off after reopen appends change notes to both files", async () => {
    await run(fakeUi());
    store.reopen();
    accept("features", "Search", "mvp");
    toReview();
    await run(fakeUi());
    for (const f of ["CLAUDE.md", "BUILD.md"]) {
      const text = fs.files.get(`/proj/${f}`)!;
      expect(text).toContain("## Plan changes (");
      expect(text).toContain("F2 Search");
    }
  });

  it("re-sign-off does not launch a second build; it tells the user to update the running one (#7)", async () => {
    await run(fakeUi());
    store.reopen();
    accept("features", "Search", "mvp");
    toReview();
    const ui = fakeUi();
    await run(ui);
    expect(ui.launchClaude).not.toHaveBeenCalled();
    expect(ui.planUpdated).toHaveBeenCalledWith(ROOT);
  });

  it("re-sign-off approved later via the status bar also only notifies (#7)", async () => {
    await run(fakeUi());
    store.reopen();
    toReview();
    const ui = fakeUi({ reviewBuildMd: vi.fn(async () => "edit") });
    await run(ui);
    expect(ui.planUpdated).toHaveBeenCalledWith(ROOT);
    expect(ui.launchClaude).not.toHaveBeenCalled();
  });

  it("signOff failure goes through ui.error, plan unchanged, nothing launched", async () => {
    store.addCaptured("vision", "Loose", "d", "q");
    const ui = fakeUi();
    const g = gen();
    await run(ui, g);
    expect(ui.error).toHaveBeenCalledWith(expect.stringContaining("Sign-off failed"));
    expect(store.get().stage).toBe("review");
    expect(store.get().signOffs).toHaveLength(0);
    expect(g).not.toHaveBeenCalled();
    expect(ui.launchClaude).not.toHaveBeenCalled();
  });

  it("a rejected previously-accepted item appears under Removed after re-sign-off", async () => {
    await run(fakeUi());
    store.reopen();
    store.userDecide("F1", "rejected");
    accept("features", "Other", "mvp");
    toReview();
    await run(fakeUi());
    const md = fs.files.get("/proj/CLAUDE.md")!;
    expect(md).toMatch(/### Removed\n\n- F1 Login/);
  });
});

describe("approval", () => {
  it("approve resolves true, cancel resolves false, both are no-ops when idle", async () => {
    expect(approve()).toBe(false);
    cancelApproval();
    const a = beginApproval();
    expect(approve()).toBe(true);
    expect(await a.result).toBe(true);
    const b = beginApproval();
    cancelApproval();
    expect(await b.result).toBe(false);
  });
  it("a newer wait cancels the older one", async () => {
    const a = beginApproval();
    const b = beginApproval();
    expect(await a.result).toBe(false);
    approve();
    expect(await b.result).toBe(true);
  });
  it("a stale token cannot cancel a newer wait (#8)", async () => {
    const a = beginApproval();
    const b = beginApproval();
    cancelApproval(a.token); // the old toast's Cancel, clicked late
    expect(approve()).toBe(true);
    expect(await b.result).toBe(true);
  });
  it("the current token cancels its own wait", async () => {
    const a = beginApproval();
    cancelApproval(a.token);
    expect(await a.result).toBe(false);
  });
});

describe("change notes per sign-off pair (minor)", () => {
  it("each note compares consecutive sign-offs, so older notes stay correct", async () => {
    const ui = () => fakeUi();
    const run = () => runHandoff({ root: ROOT, store, fs, generateBuildMd: async () => "## Milestone 1: x\n", ui: ui() });
    accept("features", "A", "mvp");
    toReview();
    await run();
    store.reopen();
    accept("features", "B", "mvp");
    toReview();
    await run();
    store.reopen();
    accept("features", "C", "mvp");
    store.userDecide("F1", "rejected");
    toReview();
    await run();
    const notes = changeNotes(store.get()).split("## Plan changes").slice(1);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("- F2 B");
    expect(notes[0]).not.toContain("F3");
    expect(notes[0]).not.toContain("Removed");
    expect(notes[1]).toContain("- F3 C");
    expect(notes[1]).toMatch(/### Removed\n\n- F1 A/);
  });
});

describe("vscodeUi approval toast (#8)", () => {
  beforeEach(() => __test.reset());
  afterEach(() => vi.restoreAllMocks());

  it("dismissing the Edit toast does not cancel; the status-bar approve still resolves true", async () => {
    vi.spyOn(window, "showInformationMessage").mockResolvedValue(undefined);
    const wait = vscodeUi().waitForApproval();
    await new Promise((r) => setTimeout(r, 5));
    expect(__test.statusItems[0]).toMatchObject({ shown: true, command: APPROVE_COMMAND });
    expect(approve()).toBe(true);
    expect(await wait).toBe(true);
    expect(__test.statusItems[0].disposed).toBe(true);
  });

  it("only the explicit Cancel button cancels", async () => {
    vi.spyOn(window, "showInformationMessage").mockResolvedValue("Cancel");
    expect(await vscodeUi().waitForApproval()).toBe(false);
  });

  it("planUpdated offers a new terminal that runs the update prompt (#7)", async () => {
    const info = vi.spyOn(window, "showInformationMessage").mockResolvedValue("Open new terminal");
    vscodeUi().planUpdated(ROOT);
    await vi.waitFor(() => expect(__test.terminals).toHaveLength(1));
    expect(info.mock.calls[0][0]).toMatch(/Plan updated.*Read the Plan changes in CLAUDE\.md and BUILD\.md and apply them/);
    expect(__test.terminals[0].sent).toEqual([`claude "${UPDATE_PROMPT}"`]);
  });
});

describe("Ideation: Approve BUILD.md without a pending wait (#8)", () => {
  let dir: string;
  beforeEach(async () => {
    __test.reset();
    dir = await nodeFs.mkdtemp(nodePath.join(os.tmpdir(), "ideation-approve-"));
    workspace.workspaceFolders = [{ uri: Uri.file(dir), name: "w", index: 0 }];
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await nodeFs.rm(dir, { recursive: true, force: true });
  });

  const writePlan = async (signOffs: number) => {
    const plan: Plan = {
      version: 1,
      projectName: "P",
      stage: "signed_off",
      items: [],
      signOffs: Array.from({ length: signOffs }, () => ({ at: "2026-12-09T00:00:00Z", acceptedIds: [] })),
    };
    await nodeFs.mkdir(nodePath.join(dir, ".ideation"));
    await nodeFs.writeFile(nodePath.join(dir, ".ideation", "plan.json"), JSON.stringify(plan));
  };
  const ctx = () =>
    ({
      extensionUri: Uri.file("/ext"),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => {} },
      secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} },
    }) as any;

  it("launches Claude Code when the plan is signed off and BUILD.md exists", async () => {
    await writePlan(1);
    await nodeFs.writeFile(nodePath.join(dir, "BUILD.md"), "## Milestone 1");
    activate(ctx());
    await __test.commands.get(APPROVE_COMMAND)!();
    expect(__test.terminals).toHaveLength(1);
    expect(__test.terminals[0].sent).toEqual([`claude "${START_PROMPT}"`]);
  });

  it("after a re-sign-off it only notifies", async () => {
    await writePlan(2);
    await nodeFs.writeFile(nodePath.join(dir, "BUILD.md"), "## Milestone 1");
    const info = vi.spyOn(window, "showInformationMessage").mockResolvedValue(undefined);
    activate(ctx());
    await __test.commands.get(APPROVE_COMMAND)!();
    expect(__test.terminals).toHaveLength(0);
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/^Plan updated/), "Open new terminal");
  });

  it("explains when there is no BUILD.md", async () => {
    await writePlan(1);
    const info = vi.spyOn(window, "showInformationMessage");
    activate(ctx());
    await __test.commands.get(APPROVE_COMMAND)!();
    expect(__test.terminals).toHaveLength(0);
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/BUILD\.md/));
  });

  it("approveExisting refuses a plan that is not signed off", async () => {
    const ui = fakeUi();
    await approveExisting({ root: ROOT, store, fs, ui });
    expect(ui.launchClaude).not.toHaveBeenCalled();
    expect(ui.info).toHaveBeenCalledWith(expect.stringMatching(/sign off/i));
  });
});
