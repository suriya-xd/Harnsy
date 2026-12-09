import type { Plan, Section, Stage } from "./types";

const DESIGN_PREFIXES = ["Palette", "Typography", "Tone", "Screens"];

function accepted(plan: Plan, section: Section) {
  return plan.items.filter((i) => i.section === section && i.status === "accepted");
}

/** Returns human-readable reasons the given stage cannot be left yet. Empty = satisfied. */
export function missingFor(stage: Stage, plan: Plan): string[] {
  switch (stage) {
    case "vision":
    case "users":
    case "stack": {
      return accepted(plan, stage).length ? [] : [`At least one accepted ${stage} item`];
    }
    case "features": {
      const feats = accepted(plan, "features");
      if (!feats.length) return ["At least one accepted feature"];
      const missing: string[] = [];
      for (const f of feats) {
        if (!f.priority) missing.push(`${f.id} needs a priority (mvp or later)`);
        if (!f.detail.trim()) missing.push(`${f.id} needs a detail (acceptance criterion)`);
      }
      return missing;
    }
    case "design": {
      const titles = accepted(plan, "design").map((i) => i.title.toLowerCase());
      return DESIGN_PREFIXES.filter((p) => !titles.some((t) => t.startsWith(p.toLowerCase()))).map(
        (p) => `Accepted design item titled "${p}..."`,
      );
    }
    case "review": {
      return plan.items
        .filter((i) => i.status === "captured" || i.status === "proposed")
        .map((i) => `${i.id} is still ${i.status}`);
    }
    default:
      return [];
  }
}
