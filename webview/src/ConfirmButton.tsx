import { useState } from "react";
import type { Item, Plan } from "../../src/plan/types";
import { acceptedConflicts } from "./state";
import { post } from "./vscodeApi";

/** Accepts an item; if it conflicts with accepted items, first asks "Supersede" or "Keep both". */
export function ConfirmButton({ item, plan, label, disabled }: { item: Item; plan: Plan; label: string; disabled?: boolean }) {
  const [conflicts, setConflicts] = useState<string[] | null>(null);
  const accept = (supersede?: string[]) => {
    setConflicts(null);
    post({ type: "decide", id: item.id, status: "accepted", ...(supersede ? { supersede } : {}) });
  };

  if (conflicts) {
    return (
      <span className="conflict-choice">
        <span>Conflicts with {conflicts.join(", ")}:</span>
        <button onClick={() => accept(conflicts)}>Supersede {conflicts.join(", ")}</button>
        <button className="secondary" onClick={() => accept()}>Keep both</button>
        <button className="link" onClick={() => setConflicts(null)}>Cancel</button>
      </span>
    );
  }
  return (
    <button
      title={`Accept ${item.id}`}
      disabled={disabled}
      onClick={() => {
        const c = acceptedConflicts(item, plan);
        if (c.length) setConflicts(c);
        else accept();
      }}
    >
      {label}
    </button>
  );
}
