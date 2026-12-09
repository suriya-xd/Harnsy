import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";
import { PlanStore } from "../../src/plan/PlanStore";
import { planToolHandlers, createPlanServer } from "../../src/plan/tools";
import { MemFs } from "./memFs";

let store: PlanStore;
let ask: Mock<(q: { question: string; choices?: string[] }) => void>;
let h: ReturnType<typeof planToolHandlers>;

beforeEach(async () => {
  store = new PlanStore("/proj", new MemFs());
  await store.create("Demo");
  ask = vi.fn<(q: { question: string; choices?: string[] }) => void>();
  h = planToolHandlers(store, { askQuestion: ask });
});

const text = (r: { content: { text: string }[] }) => r.content[0].text;

describe("plan tools", () => {
  it("propose_item rejects re-proposal of rejected title (case/space-insensitive)", async () => {
    const p = await h.propose_item({ section: "features", title: "Dark Mode", detail: "d" });
    store.userDecide(p.content[0].text.match(/F\d+/)![0], "rejected");
    const r = await h.propose_item({ section: "features", title: "  dark   MODE ", detail: "d2" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("F1");
    expect(store.get().items).toHaveLength(1);
  });

  it("propose_item also blocks superseded titles", async () => {
    const a = store.addProposed("features", "Old", "d");
    const b = store.addProposed("features", "New", "d");
    store.userDecide(a.id, "accepted");
    store.userDecide(b.id, "accepted", { supersede: [a.id] });
    const r = await h.propose_item({ section: "features", title: "old", detail: "d" });
    expect(r.isError).toBe(true);
  });

  it("record_user_idea returns the new id and leaves it captured", async () => {
    const r = await h.record_user_idea({ section: "vision", title: "G", detail: "d", quote: "I want X" });
    expect(r.isError).toBeUndefined();
    expect(text(r)).toContain("V1");
    expect(store.get().items[0]).toMatchObject({ status: "captured", quote: "I want X" });
  });

  it("record_user_idea passes an optional priority through", async () => {
    await h.record_user_idea({ section: "features", title: "F", detail: "d", quote: "q", priority: "mvp" });
    expect(store.get().items[0]).toMatchObject({ status: "captured", priority: "mvp" });
  });

  it("review_idea on accepted item returns isError and plan unchanged", async () => {
    const it = store.addProposed("features", "x", "d");
    store.userDecide(it.id, "accepted");
    const before = JSON.stringify(store.get());
    const r = await h.review_idea({ id: it.id, verdict: "solid", concerns: [], conflictsWith: [] });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(store.get())).toBe(before);
  });

  it("unknown id returns isError", async () => {
    expect((await h.review_idea({ id: "ZZ9", verdict: "solid", concerns: [], conflictsWith: [] })).isError).toBe(true);
    expect((await h.update_item_detail({ id: "ZZ9", detail: "x" })).isError).toBe(true);
  });

  it("update_item_detail updates a proposed item", async () => {
    const it = store.addProposed("features", "x", "d");
    const r = await h.update_item_detail({ id: it.id, detail: "new", priority: "later" });
    expect(r.isError).toBeUndefined();
    expect(store.get().items[0]).toMatchObject({ detail: "new", priority: "later" });
  });

  it("advance_stage error lists missing", async () => {
    const r = await h.advance_stage({});
    expect(r.isError).toBe(true);
    const missing = store.advanceStage();
    expect(missing.ok).toBe(false);
    if (!missing.ok) for (const m of missing.missing) expect(text(r)).toContain(m);
  });

  it("ask_question calls ui.askQuestion", async () => {
    const r = await h.ask_question({ question: "Why?", choices: ["a", "b"] });
    expect(ask).toHaveBeenCalledWith({ question: "Why?", choices: ["a", "b"] });
    expect(text(r)).toBe("Question shown. End your turn and wait for the user's reply.");
  });

  it("get_plan returns stage and items with status and review", async () => {
    const c = store.addCaptured("vision", "v", "d", "q");
    store.setReview(c.id, { verdict: "concerns", concerns: ["c"], conflictsWith: [] });
    const out = JSON.parse(text(await h.get_plan({})));
    expect(out.stage).toBe("vision");
    expect(out.items[0]).toMatchObject({ id: "V1", status: "captured", origin: "user", review: { verdict: "concerns" } });
  });

  it("no handler can produce accepted/rejected/parked/superseded status", async () => {
    await h.record_user_idea({ section: "vision", title: "v", detail: "d", quote: "q" });
    await h.propose_item({ section: "features", title: "f", detail: "d", priority: "mvp" });
    await h.review_idea({ id: "V1", verdict: "solid", concerns: [], conflictsWith: ["F1"] });
    await h.update_item_detail({ id: "F1", title: "f2", detail: "d2" });
    await h.update_item_detail({ id: "V1", detail: "d2" });
    await h.ask_question({ question: "q" });
    await h.advance_stage({});
    await h.get_plan({});
    for (const i of store.get().items) expect(["captured", "proposed"]).toContain(i.status);
  });

  it("createPlanServer works with the real SDK module", async () => {
    // A failed import must fail this test, not skip it.
    const sdk: any = await import("@anthropic-ai/claude-agent-sdk");
    const server = createPlanServer(sdk, store, { askQuestion: ask });
    expect(server).toBeDefined();
    expect(server.type).toBe("sdk");
    expect(server.name).toBe("plan");
  });
});
