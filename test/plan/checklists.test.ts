import { describe, it, expect } from "vitest";
import { missingFor } from "../../src/plan/checklists";
import type { Item, Plan, Section } from "../../src/plan/types";

let n = 0;
const item = (section: Section, o: Partial<Item> = {}): Item => ({
  id: `T${++n}`, section, title: "t", detail: "d", origin: "claude", status: "accepted",
  createdAt: "x", ...o,
});
const plan = (items: Item[]): Plan => ({ version: 1, projectName: "p", stage: "vision", items, signOffs: [] });

describe("missingFor", () => {
  it("vision/users/stack need an accepted item", () => {
    for (const s of ["vision", "users", "stack"] as const) {
      expect(missingFor(s, plan([item(s, { status: "proposed" })]))).not.toEqual([]);
      expect(missingFor(s, plan([item(s)]))).toEqual([]);
    }
  });
  it("features need priority and detail on each accepted feature", () => {
    const bad = item("features", { id: "F1", detail: " " });
    const out = missingFor("features", plan([bad, item("features", { priority: "mvp" })]));
    expect(out.join()).toContain("F1");
    expect(missingFor("features", plan([item("features", { priority: "mvp" })]))).toEqual([]);
  });
  it("design needs the four titled items, case-insensitive", () => {
    const titles = ["palette: ink", "TYPOGRAPHY", "Tone of voice"];
    const items = titles.map((title) => item("design", { title }));
    expect(missingFor("design", plan(items))).toHaveLength(1);
    expect(missingFor("design", plan([...items, item("design", { title: "Screens list" })]))).toEqual([]);
  });
  it("review needs no captured/proposed items", () => {
    expect(missingFor("review", plan([item("vision", { status: "captured" })]))).toHaveLength(1);
    expect(missingFor("review", plan([item("vision", { status: "rejected" })]))).toEqual([]);
  });
});
