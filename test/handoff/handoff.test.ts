import { describe, it, expect, beforeEach, vi } from "vitest";
import { PlanStore } from "../../src/plan/PlanStore";
import type { Plan } from "../../src/plan/types";
import { MemFs } from "../plan/memFs";
import { renderClaudeMd } from "../../src/handoff/claudeMd";
import { diffPlans, renderChangeNote } from "../../src/handoff/changes";
import { generateBuildMd } from "../../src/handoff/buildMd";
import { beginApproval, approve, cancelApproval } from "../../src/handoff/approval";
import { runHandoff, type HandoffUi } from "../../src/handoff/Handoff";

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
    // the store has no UI path to demote accepted items; set statuses directly
    store.get().items.find((i) => i.id === a.id)!.status = "rejected";
    store.get().items.find((i) => i.id === b.id)!.status = "parked";
    store.userDecide(d.id, "accepted", { supersede: [c.id] });
    const diff = diffPlans(prev, store.get());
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
    expect(ui.launchClaude).toHaveBeenCalledWith(ROOT);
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
    expect(ui.launchClaude).toHaveBeenCalledWith(ROOT);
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
    expect(ui.info).toHaveBeenCalledWith(expect.stringMatching(/sign off again/));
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
    approve();
    cancelApproval();
    const a = beginApproval();
    approve();
    expect(await a).toBe(true);
    const b = beginApproval();
    cancelApproval();
    expect(await b).toBe(false);
  });
  it("a newer wait cancels the older one", async () => {
    const a = beginApproval();
    const b = beginApproval();
    expect(await a).toBe(false);
    approve();
    expect(await b).toBe(true);
  });
});
