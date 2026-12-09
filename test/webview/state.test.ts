import { describe, it, expect } from "vitest";
import { reduce, initialState, acceptedConflicts, confirmableItems, type ViewState } from "../../webview/src/state";
import { hexCodes, typographyFonts } from "../../webview/src/design";
import type { Item, Plan } from "../../src/plan/types";

const item = (o: Partial<Item> & Pick<Item, "id">): Item => ({
  section: "features",
  title: o.id,
  detail: "",
  origin: "user",
  status: "captured",
  createdAt: "2026-12-09T00:00:00Z",
  ...o,
});
const plan = (items: Item[] = []): Plan => ({ version: 1, projectName: "P", stage: "vision", items, signOffs: [] });
const ev = (event: any) => ({ type: "event" as const, event });
const run = (s: ViewState, ...msgs: Parameters<typeof reduce>[1][]) => msgs.reduce(reduce, s);

describe("reduce", () => {
  it("plan msg replaces plan", () => {
    const a = plan([item({ id: "F1" })]);
    const b = plan([item({ id: "F2" })]);
    const s = run(initialState, { type: "plan", plan: a }, { type: "plan", plan: b });
    expect(s.plan).toBe(b);
  });

  it("assistant_text appends to last assistant entry until turn_end", () => {
    let s = run(
      initialState,
      ev({ kind: "assistant_text", text: "Hello" }),
      ev({ kind: "tool_chip", name: "capture_item" }),
      ev({ kind: "assistant_text", text: "Next?" }),
    );
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]).toMatchObject({ role: "assistant", text: "Hello\n\nNext?", tools: ["capture_item"], done: false });
    s = run(s, ev({ kind: "turn_end" }), ev({ kind: "assistant_text", text: "New turn" }));
    expect(s.messages).toHaveLength(2);
    expect(s.messages[0]).toMatchObject({ done: true });
    expect(s.messages[1]).toMatchObject({ role: "assistant", text: "New turn", done: false });
  });

  it("question sets pendingQuestion, and the user's reply clears it", () => {
    let s = run(initialState, ev({ kind: "question", question: "Who uses it?", choices: ["Me", "Team"] }));
    expect(s.pendingQuestion).toEqual({ question: "Who uses it?", choices: ["Me", "Team"] });
    s = run(s, { type: "userSent", text: "Team" });
    expect(s.pendingQuestion).toBeUndefined();
    expect(s.messages.at(-1)).toEqual({ role: "user", text: "Team" });
  });

  it("busy toggles", () => {
    const s1 = run(initialState, { type: "busy", busy: true });
    expect(s1.busy).toBe(true);
    expect(run(s1, { type: "busy", busy: false }).busy).toBe(false);
  });

  it("error adds an error entry and closes the open assistant entry", () => {
    const s = run(initialState, ev({ kind: "assistant_text", text: "Hi" }), ev({ kind: "error", message: "boom" }));
    expect(s.messages).toEqual([
      expect.objectContaining({ role: "assistant", done: true }),
      { role: "error", text: "boom" },
    ]);
  });

  it("turn_end attaches Confirm only to new captured items with a solid verdict", () => {
    const solid = { verdict: "solid" as const, concerns: [], conflictsWith: [] };
    const before = plan([item({ id: "F1", review: solid })]);
    const after = plan([
      item({ id: "F1", review: solid }), // already present when the user sent
      item({ id: "F2", review: solid }), // new + solid -> confirm
      item({ id: "F3", review: { verdict: "concerns", concerns: ["vague"], conflictsWith: [] } }),
      item({ id: "F4" }), // new, unreviewed
      item({ id: "F5", status: "proposed", review: solid }),
    ]);
    const s = run(
      initialState,
      { type: "plan", plan: before },
      { type: "userSent", text: "add stuff" },
      ev({ kind: "assistant_text", text: "Captured." }),
      { type: "plan", plan: after },
      ev({ kind: "turn_end" }),
    );
    expect(s.messages.at(-1)).toMatchObject({ role: "assistant", confirmIds: ["F2"] });
  });

  it("turn_end with no assistant text still shows Confirm in a new assistant entry", () => {
    const solid = { verdict: "solid" as const, concerns: [], conflictsWith: [] };
    const s = run(
      initialState,
      { type: "plan", plan: plan() },
      { type: "userSent", text: "x" },
      { type: "plan", plan: plan([item({ id: "V1", section: "vision", review: solid })]) },
      ev({ kind: "turn_end" }),
    );
    expect(s.messages.at(-1)).toMatchObject({ role: "assistant", text: "", confirmIds: ["V1"], done: true });
  });
});

describe("critique-then-confirm after a revision (#5)", () => {
  const solid = { verdict: "solid" as const, concerns: [], conflictsWith: [] };
  const concerns = { verdict: "concerns" as const, concerns: ["vague"], conflictsWith: [] };

  it("an existing captured item revised from concerns to solid gets an inline Confirm", () => {
    const s = run(
      initialState,
      { type: "plan", plan: plan([item({ id: "F1", review: concerns })]) },
      { type: "userSent", text: "make it sharper" },
      { type: "plan", plan: plan([item({ id: "F1", detail: "sharper", review: solid })]) },
      ev({ kind: "turn_end" }),
    );
    expect(s.messages.at(-1)).toMatchObject({ role: "assistant", confirmIds: ["F1"] });
  });

  it("an item already captured-and-solid at turn start is not offered again", () => {
    const s = run(
      initialState,
      { type: "plan", plan: plan([item({ id: "F1", review: solid })]) },
      { type: "userSent", text: "unrelated" },
      ev({ kind: "assistant_text", text: "ok" }),
      ev({ kind: "turn_end" }),
    );
    expect(s.messages.at(-1)).not.toHaveProperty("confirmIds");
  });

  it("a revision that arrives across two turns compares against the latest turn start", () => {
    let s = run(
      initialState,
      { type: "plan", plan: plan([]) },
      { type: "userSent", text: "idea" },
      { type: "plan", plan: plan([item({ id: "F1", review: concerns })]) },
      ev({ kind: "turn_end" }),
    );
    expect(s.messages.at(-1)).not.toHaveProperty("confirmIds");
    s = run(
      s,
      { type: "userSent", text: "revised" },
      { type: "plan", plan: plan([item({ id: "F1", review: solid })]) },
      ev({ kind: "turn_end" }),
    );
    expect(s.messages.at(-1)).toMatchObject({ confirmIds: ["F1"] });
  });
});

describe("confirmableItems (#1)", () => {
  it("lists captured items only, and hides features with no priority", () => {
    const p = plan([
      item({ id: "F1", priority: "mvp" }),
      item({ id: "F2" }),
      item({ id: "V1", section: "vision" }),
      item({ id: "F3", status: "accepted", priority: "mvp" }),
    ]);
    const r = confirmableItems(["F1", "F2", "V1", "F3", "F9"], p);
    expect(r.ready.map((i) => i.id)).toEqual(["F1", "V1"]);
    expect(r.needPriority.map((i) => i.id)).toEqual(["F2"]);
  });
});

describe("acceptedConflicts", () => {
  it("returns only conflict ids that are currently accepted", () => {
    const p = plan([
      item({ id: "F1", status: "accepted" }),
      item({ id: "F2", status: "rejected" }),
      item({ id: "F3", review: { verdict: "solid", concerns: [], conflictsWith: ["F1", "F2", "F9"] } }),
    ]);
    expect(acceptedConflicts(p.items[2], p)).toEqual(["F1"]);
    expect(acceptedConflicts(p.items[0], p)).toEqual([]);
  });
});

describe("design helpers", () => {
  it("finds #rrggbb hex codes", () => {
    expect(hexCodes("Primary #1A2b3c, accent #ff0000; not #fff or #12345g")).toEqual(["#1A2b3c", "#ff0000"]);
  });
  it("takes font names from the title when it names them (detail ignored or empty)", () => {
    expect(typographyFonts("Typography: Inter / Source Serif 4, \"Fira Code\"", "")).toEqual([
      "Inter",
      "Source Serif 4",
      "Fira Code",
    ]);
    expect(typographyFonts("Typography: Inter", "Fira Code for code")).toEqual(["Inter"]);
  });
  it("falls back to font names in the detail when the title has none", () => {
    expect(typographyFonts("Typography", "Inter for body, \"Fira Code\" for code")).toEqual(["Inter", "Fira Code"]);
    expect(typographyFonts("Typography: modern and friendly", "Headings: Playfair Display; body: Inter")).toEqual([
      "Playfair Display",
      "Inter",
    ]);
  });
  it("returns [] for a bare Typography item with an empty detail, undefined for other titles", () => {
    expect(typographyFonts("Typography", "")).toEqual([]);
    expect(typographyFonts("Typography", "clean, lowercase, airy")).toEqual([]);
    expect(typographyFonts("Palette: warm", "Inter")).toBeUndefined();
  });
});
