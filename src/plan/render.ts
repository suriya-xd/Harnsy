import type { Item, Plan, Section } from "./types";

export type DocName = "PROJECT.md" | "FEATURES.md" | "TECH_STACK.md" | "DESIGN.md" | "DECISIONS.md";
export type RenderedDocs = Record<DocName, string>;

const GENERATED = "<!-- generated from .ideation/plan.json — edit via the Ideation panel -->";

const DOCS: { name: DocName; title: string; sections: Section[] }[] = [
  { name: "PROJECT.md", title: "Project", sections: ["vision", "users"] },
  { name: "FEATURES.md", title: "Features", sections: ["features"] },
  { name: "TECH_STACK.md", title: "Tech Stack", sections: ["stack"] },
  { name: "DESIGN.md", title: "Design", sections: ["design"] },
  { name: "DECISIONS.md", title: "Decisions", sections: ["decisions"] },
];

const SUBSECTION_TITLE: Partial<Record<Section, string>> = { vision: "Vision", users: "Users" };

const byId = (a: Item, b: Item) => a.id.localeCompare(b.id, "en", { numeric: true });

function renderItem(it: Item, heading: string): string[] {
  const lines = [`${heading} ${it.id} ${it.title}`, ""];
  if (it.detail.trim()) lines.push(it.detail.trim(), "");
  if (it.priority) lines.push(`Priority: ${it.priority}`, "");
  lines.push(`(origin: ${it.origin === "user" ? "you" : "Claude"})`, "");
  return lines;
}

const laterLine = (it: Item) => `- ${it.id} ${it.title}`;

const outOfScopeLine = (it: Item) =>
  it.status === "rejected"
    ? `- ${it.id} ${it.title} — rejected`
    : `- ${it.id} ${it.title} — superseded by ${it.supersededBy ?? "unknown"}`;

function renderDoc(plan: Plan, doc: (typeof DOCS)[number]): string {
  const items = plan.items.filter((i) => doc.sections.includes(i.section));
  const accepted = items.filter((i) => i.status === "accepted").sort(byId);
  const parked = items.filter((i) => i.status === "parked").sort(byId);
  const outOfScope = items
    .filter((i) => i.status === "rejected" || i.status === "superseded")
    .sort(byId);

  const lines: string[] = [GENERATED, "", `# ${doc.title}`, ""];

  if (doc.sections.length > 1) {
    for (const section of doc.sections) {
      lines.push(`## ${SUBSECTION_TITLE[section]}`, "");
      for (const it of accepted.filter((i) => i.section === section)) {
        lines.push(...renderItem(it, "###"));
      }
    }
  } else {
    for (const it of accepted) lines.push(...renderItem(it, "##"));
  }

  if (parked.length) lines.push("## Later", "", ...parked.map(laterLine), "");
  if (outOfScope.length) lines.push("## Out of scope", "", ...outOfScope.map(outOfScopeLine), "");

  return lines.join("\n").trimEnd() + "\n";
}

/** Pure: renders the plan into the five docs/plan files. Only accepted items appear in bodies. */
export function renderDocs(plan: Plan): RenderedDocs {
  const out = {} as RenderedDocs;
  for (const doc of DOCS) out[doc.name] = renderDoc(plan, doc);
  return out;
}
