import type { Item, Plan } from "../plan/types";

export interface PlanDiff {
  added: Item[];
  removed: Item[];
  superseded: Item[];
}

/**
 * Compares two sign-offs' accepted ids. The plan's current items supply only titles and, for
 * items that left the accepted set, whether they were superseded or removed.
 */
export function diffPlans(prevAcceptedIds: string[], nextAcceptedIds: string[], plan: Plan): PlanDiff {
  const prev = new Set(prevAcceptedIds);
  const next = new Set(nextAcceptedIds);
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  const items = (ids: string[]) => ids.map((id) => byId.get(id)).filter((i): i is Item => !!i);
  const gone = items(prevAcceptedIds.filter((id) => !next.has(id)));
  return {
    added: items(nextAcceptedIds.filter((id) => !prev.has(id))),
    removed: gone.filter((i) => i.status !== "superseded"),
    superseded: gone.filter((i) => i.status === "superseded"),
  };
}

const line = (i: Item) => `- ${i.id} ${i.title}`;

/** A dated "Plan changes" section; empty sections are omitted, and "" when nothing changed. */
export function renderChangeNote(date: string, d: PlanDiff): string {
  const parts: string[] = [];
  const add = (title: string, items: Item[]) => {
    if (items.length) parts.push(`### ${title}`, "", ...items.map(line), "");
  };
  add("Added", d.added);
  add("Removed", d.removed);
  add("Superseded", d.superseded);
  if (!parts.length) return "";
  return [`## Plan changes (${date})`, "", ...parts].join("\n").trimEnd() + "\n";
}

/** Change notes for every consecutive pair of sign-offs, oldest first, joined by blank lines. */
export function changeNotes(plan: Plan): string {
  const notes: string[] = [];
  for (let n = 1; n < plan.signOffs.length; n++) {
    const [prev, cur] = [plan.signOffs[n - 1], plan.signOffs[n]];
    const note = renderChangeNote(cur.at.slice(0, 10), diffPlans(prev.acceptedIds, cur.acceptedIds, plan));
    if (note) notes.push(note);
  }
  return notes.join("\n");
}

/** Appends the change notes (if any) to a document. */
export function withChangeNotes(doc: string, plan: Plan): string {
  const notes = changeNotes(plan);
  return notes ? doc.trimEnd() + "\n\n" + notes : doc.trimEnd() + "\n";
}
