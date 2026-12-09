import { describe, it, expect } from "vitest";
import { renderDocs } from "../../src/plan/render";
import { writeDocs } from "../../src/plan/writeDocs";
import { MemFs } from "./memFs";
import type { Item, Plan } from "../../src/plan/types";

const mk = (over: Partial<Item> & Pick<Item, "id" | "section" | "title">): Item => ({
  detail: "",
  origin: "user",
  status: "accepted",
  createdAt: "2026-12-09T00:00:00.000Z",
  ...over,
});

const planOf = (items: Item[]): Plan => ({
  version: 1,
  projectName: "Demo",
  stage: "review",
  items,
  signOffs: [],
});

const ALL_FILES = ["PROJECT.md", "FEATURES.md", "TECH_STACK.md", "DESIGN.md", "DECISIONS.md"] as const;

describe("renderDocs", () => {
  it("body contains only accepted items", () => {
    const docs = renderDocs(
      planOf([
        mk({ id: "F1", section: "features", title: "Login" }),
        mk({ id: "F2", section: "features", title: "Maybe later", status: "proposed", origin: "claude" }),
      ]),
    );
    expect(docs["FEATURES.md"]).toContain("## F1 Login");
    expect(docs["FEATURES.md"]).not.toContain("F2");
    expect(docs["FEATURES.md"]).not.toContain("Maybe later");
  });

  it("rejected appears only under Out of scope", () => {
    const docs = renderDocs(
      planOf([mk({ id: "F3", section: "features", title: "Nope", status: "rejected" })]),
    );
    const f = docs["FEATURES.md"];
    expect(f).not.toContain("## F3");
    expect(f.indexOf("## Out of scope")).toBeGreaterThan(-1);
    expect(f.indexOf("- F3 Nope — rejected")).toBeGreaterThan(f.indexOf("## Out of scope"));
    expect(f).not.toContain("## Later");
  });

  it("parked appears only under Later", () => {
    const docs = renderDocs(
      planOf([mk({ id: "F4", section: "features", title: "Someday", status: "parked" })]),
    );
    const f = docs["FEATURES.md"];
    expect(f).not.toContain("## F4");
    expect(f.indexOf("- F4 Someday")).toBeGreaterThan(f.indexOf("## Later"));
    expect(f).not.toContain("## Out of scope");
  });

  it("captured and proposed appear nowhere", () => {
    const docs = renderDocs(
      planOf([
        mk({ id: "V1", section: "vision", title: "CAPTUREDTITLE", status: "captured" }),
        mk({ id: "F9", section: "features", title: "PROPOSEDTITLE", status: "proposed", origin: "claude" }),
      ]),
    );
    for (const name of ALL_FILES) {
      expect(docs[name]).not.toContain("CAPTUREDTITLE");
      expect(docs[name]).not.toContain("PROPOSEDTITLE");
    }
  });

  it("superseded lists its replacement id", () => {
    const docs = renderDocs(
      planOf([
        mk({ id: "F1", section: "features", title: "New" }),
        mk({ id: "F5", section: "features", title: "Old", status: "superseded", supersededBy: "F1" }),
      ]),
    );
    expect(docs["FEATURES.md"]).toContain("- F5 Old — superseded by F1");
  });

  it("features show priority", () => {
    const docs = renderDocs(
      planOf([
        mk({ id: "F1", section: "features", title: "Login", priority: "mvp" }),
        mk({ id: "F2", section: "features", title: "Export", priority: "later" }),
      ]),
    );
    const f = docs["FEATURES.md"];
    expect(f).toContain("## F1 Login");
    expect(f.indexOf("Priority: mvp")).toBeGreaterThan(f.indexOf("## F1 Login"));
    expect(f.indexOf("Priority: later")).toBeGreaterThan(f.indexOf("## F2 Export"));
  });

  it("PROJECT.md holds vision and users subsections with ### items", () => {
    const docs = renderDocs(
      planOf([
        mk({ id: "V1", section: "vision", title: "Goal" }),
        mk({ id: "U1", section: "users", title: "Builder" }),
      ]),
    );
    const p = docs["PROJECT.md"];
    expect(p).toContain("## Vision");
    expect(p).toContain("### V1 Goal");
    expect(p).toContain("## Users");
    expect(p).toContain("### U1 Builder");
    expect(p.indexOf("### V1 Goal")).toBeLessThan(p.indexOf("## Users"));
  });

  it("origin renders as you or Claude", () => {
    const docs = renderDocs(
      planOf([
        mk({ id: "F1", section: "features", title: "A", origin: "user" }),
        mk({ id: "F2", section: "features", title: "B", origin: "claude" }),
      ]),
    );
    expect(docs["FEATURES.md"]).toContain("(origin: you)");
    expect(docs["FEATURES.md"]).toContain("(origin: Claude)");
  });

  it("omits Later and Out of scope headings when empty", () => {
    const docs = renderDocs(planOf([mk({ id: "F1", section: "features", title: "A" })]));
    expect(docs["FEATURES.md"]).not.toContain("## Later");
    expect(docs["FEATURES.md"]).not.toContain("## Out of scope");
  });

  it("orders items numerically, so F2 sorts before F10", () => {
    const docs = renderDocs(
      planOf([
        mk({ id: "F10", section: "features", title: "Ten" }),
        mk({ id: "F2", section: "features", title: "Two" }),
      ]),
    );
    const f = docs["FEATURES.md"];
    expect(f.indexOf("## F2 Two")).toBeLessThan(f.indexOf("## F10 Ten"));
  });

  it("starts each file with the generated comment, then the title", () => {
    const docs = renderDocs(planOf([]));
    const comment = "<!-- generated from .ideation/plan.json — edit via the Ideation panel -->";
    expect(docs["PROJECT.md"].startsWith(`${comment}\n\n# Project\n`)).toBe(true);
    expect(docs["FEATURES.md"].startsWith(`${comment}\n\n# Features\n`)).toBe(true);
    expect(docs["TECH_STACK.md"].startsWith(`${comment}\n\n# Tech Stack\n`)).toBe(true);
    expect(docs["DESIGN.md"].startsWith(`${comment}\n\n# Design\n`)).toBe(true);
    expect(docs["DECISIONS.md"].startsWith(`${comment}\n\n# Decisions\n`)).toBe(true);
  });

  it("matches the fixture snapshot", () => {
    const docs = renderDocs(
      planOf([
        mk({ id: "V1", section: "vision", title: "Ship a plan tool", detail: "Turn talk into a plan." }),
        mk({ id: "V2", section: "vision", title: "Parked vision", status: "parked" }),
        mk({ id: "U1", section: "users", title: "Solo builder", origin: "claude" }),
        mk({ id: "F1", section: "features", title: "Interview", priority: "mvp", detail: "Claude asks questions." }),
        mk({ id: "F2", section: "features", title: "Export", priority: "later", origin: "claude" }),
        mk({ id: "F10", section: "features", title: "Rejected idea", status: "rejected" }),
        mk({ id: "F11", section: "features", title: "Old approach", status: "superseded", supersededBy: "F1" }),
        mk({ id: "S1", section: "stack", title: "TypeScript", detail: "Strict mode." }),
        mk({ id: "D1", section: "design", title: "Calm UI" }),
        mk({ id: "X1", section: "decisions", title: "Use Markdown", detail: "Plain files." }),
        mk({ id: "F12", section: "features", title: "Captured only", status: "captured" }),
      ]),
    );
    expect({
      "PROJECT.md": docs["PROJECT.md"],
      "FEATURES.md": docs["FEATURES.md"],
      "TECH_STACK.md": docs["TECH_STACK.md"],
      "DESIGN.md": docs["DESIGN.md"],
      "DECISIONS.md": docs["DECISIONS.md"],
    }).toMatchSnapshot();
  });
});

describe("writeDocs", () => {
  it("writes the five files into docs/plan", async () => {
    const fs = new MemFs();
    await writeDocs("/proj", planOf([mk({ id: "F1", section: "features", title: "Login" })]), fs);
    const written = fs.paths().sort();
    expect(written).toEqual(ALL_FILES.map((n) => `/proj/docs/plan/${n}`).sort());
    expect(fs.files.get("/proj/docs/plan/FEATURES.md")).toContain("## F1 Login");
  });
});
