import type { Item, Plan } from "../plan/types";

export interface PlanDiff {
  added: Item[];
  removed: Item[];
  superseded: Item[];
}

/** Compares the previous sign-off's accepted ids with the plan's current item statuses. */
export function diffPlans(prevAcceptedIds: string[], plan: Plan): PlanDiff {
  const prev = new Set(prevAcceptedIds);
  return {
    added: plan.items.filter((i) => i.status === "accepted" && !prev.has(i.id)),
    removed: plan.items.filter((i) => prev.has(i.id) && (i.status === "rejected" || i.status === "parked")),
    superseded: plan.items.filter((i) => prev.has(i.id) && i.status === "superseded"),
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
    const note = renderChangeNote(plan.signOffs[n].at.slice(0, 10), diffPlans(plan.signOffs[n - 1].acceptedIds, plan));
    if (note) notes.push(note);
  }
  return notes.join("\n");
}

/** Appends the change notes (if any) to a document. */
export function withChangeNotes(doc: string, plan: Plan): string {
  const notes = changeNotes(plan);
  return notes ? doc.trimEnd() + "\n\n" + notes : doc.trimEnd() + "\n";
}
