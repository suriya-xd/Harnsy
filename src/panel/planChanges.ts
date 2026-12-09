import type { Plan, Priority, Status } from "../plan/types";

interface ItemSnap {
  status: Status;
  priority?: Priority;
  supersededBy?: string;
}

type Snapshot = Map<string, ItemSnap>;

function snapshot(plan: Plan): Snapshot {
  return new Map(plan.items.map((i) => [i.id, { status: i.status, priority: i.priority, supersededBy: i.supersededBy }]));
}

const same = (a: ItemSnap | null | undefined, b: ItemSnap | null | undefined) =>
  a?.status === b?.status && a?.priority === b?.priority && a?.supersededBy === b?.supersededBy;

/**
 * Tracks the user's clicks so Claude hears about them. `known` is the plan as of Claude's last
 * turn end; `preUser` holds each item's state before the user's first click on it since the last
 * send (null for items the user created), so clicks made mid-turn are not absorbed by turn end.
 */
export class UserChangeTracker {
  private known: Snapshot;
  private preUser = new Map<string, ItemSnap | null>();
  private notes: string[] = [];

  constructor(plan: Plan) {
    this.known = snapshot(plan);
  }

  /** Runs a user-side mutation and remembers the prior state of every item it touched. */
  record(getPlan: () => Plan, mutate: () => void): void {
    const before = snapshot(getPlan());
    mutate();
    for (const [id, after] of snapshot(getPlan())) {
      const prior = before.get(id) ?? null;
      if (!same(prior, after) && !this.preUser.has(id)) this.preUser.set(id, prior);
    }
  }

  /** A free-form event to report once, e.g. "plan reopened by you after sign-off". */
  note(text: string): void {
    this.notes.push(text);
  }

  /** Claude's turn ended: it has seen the plan as it is now (the user's unsent clicks aside). */
  turnEnded(plan: Plan): void {
    this.known = snapshot(plan);
  }

  /** "[Plan changes since your last turn: ...]" for the next message, or "" if none; marks them as told. */
  takePrefix(plan: Plan): string {
    const parts: string[] = [];
    const added: string[] = [];
    for (const item of plan.items) {
      const base = this.preUser.has(item.id) ? this.preUser.get(item.id)! : this.known.get(item.id);
      if (base === undefined) continue; // created by Claude in a turn that has not ended
      if (base === null) {
        added.push(`${item.id} added by you (${[item.status, item.priority].filter(Boolean).join(", ")})`);
        continue;
      }
      const changes: string[] = [];
      if (item.status !== base.status) {
        if (item.status === "superseded") changes.push(`superseded by ${item.supersededBy}`);
        else if (base.status === "rejected" && item.status === "proposed") changes.push("restored to proposed");
        else changes.push(item.status);
      }
      if (item.priority !== base.priority && item.priority) changes.push(`priority ${item.priority}`);
      if (changes.length) parts.push(`${item.id} ${changes.join(", ")}`);
    }
    this.known = snapshot(plan);
    this.preUser.clear();
    const all = [...this.notes.splice(0), ...parts, ...added];
    return all.length ? `[Plan changes since your last turn: ${all.join("; ")}]` : "";
  }
}
