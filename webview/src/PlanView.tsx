import { useState } from "react";
import { missingFor } from "../../src/plan/checklists";
import { STAGES } from "../../src/plan/types";
import type { Plan, Priority, Section } from "../../src/plan/types";
import { ItemCard } from "./ItemCard";
import { post } from "./vscodeApi";

const SECTIONS: { id: Section; label: string }[] = [
  { id: "vision", label: "Vision" },
  { id: "users", label: "Users" },
  { id: "features", label: "Features" },
  { id: "stack", label: "Stack" },
  { id: "design", label: "Design" },
  { id: "decisions", label: "Decisions" },
];
const CLOSED = new Set(["rejected", "superseded"]);

export function PlanView({ plan }: { plan: Plan }) {
  const locked = plan.stage === "signed_off";
  const stageMissing = locked ? [] : missingFor(plan.stage, plan);
  const canSignOff = plan.stage === "review" && missingFor("review", plan).length === 0;

  return (
    <section className="plan">
      <h1>{plan.projectName}</h1>
      <StageBar plan={plan} />
      {stageMissing.length > 0 && (
        <div className="missing">
          <span className="muted">To finish this stage:</span>
          <ul>
            {stageMissing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {SECTIONS.map((s) => (
        <PlanSection key={s.id} section={s.id} label={s.label} plan={plan} locked={locked} />
      ))}
      <footer className="plan-footer">
        {locked ? (
          <button className="secondary" onClick={() => post({ type: "reopen" })}>
            Reopen ideation
          </button>
        ) : (
          <button
            disabled={!canSignOff}
            title={canSignOff ? "Sign off the plan" : "Available in the review stage once nothing is left captured or proposed"}
            onClick={() => post({ type: "signOff" })}
          >
            Sign off &amp; build
          </button>
        )}
      </footer>
    </section>
  );
}

function StageBar({ plan }: { plan: Plan }) {
  const current = STAGES.indexOf(plan.stage);
  return (
    <ol className="stages">
      {STAGES.map((s, i) => (
        <li key={s} className={i < current ? "done" : i === current ? "current" : ""}>
          {s.replace("_", " ")}
        </li>
      ))}
    </ol>
  );
}

function PlanSection({ section, label, plan, locked }: { section: Section; label: string; plan: Plan; locked: boolean }) {
  const items = plan.items.filter((i) => i.section === section);
  const live = items.filter((i) => !CLOSED.has(i.status));
  const closed = items.filter((i) => CLOSED.has(i.status));
  return (
    <div className="section">
      <h2>{label}</h2>
      {live.length === 0 && <p className="muted">Nothing yet.</p>}
      {live.map((i) => (
        <ItemCard key={i.id} item={i} plan={plan} locked={locked} />
      ))}
      {closed.length > 0 && (
        <details>
          <summary className="muted">{closed.length} rejected or superseded</summary>
          {closed.map((i) => (
            <ItemCard key={i.id} item={i} plan={plan} locked={locked} />
          ))}
        </details>
      )}
      {!locked && <AddForm section={section} />}
    </div>
  );
}

function AddForm({ section }: { section: Section }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [priority, setPriority] = useState<Priority | "">("");
  // Features must arrive complete: the features checklist needs a detail and a priority.
  const isFeature = section === "features";
  const valid = !!title.trim() && (!isFeature || (!!detail.trim() && !!priority));
  if (!open) {
    return (
      <button className="link" onClick={() => setOpen(true)}>
        + add
      </button>
    );
  }
  const close = () => {
    setOpen(false);
    setTitle("");
    setDetail("");
    setPriority("");
  };
  return (
    <form
      className="add-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        post({ type: "addItem", section, title: title.trim(), detail: detail.trim(), ...(priority ? { priority } : {}) });
        close();
      }}
    >
      <input autoFocus placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <textarea
        placeholder={isFeature ? "Acceptance criterion (required)" : "Detail"}
        rows={2}
        value={detail}
        onChange={(e) => setDetail(e.target.value)}
      />
      {isFeature && (
        <select value={priority} onChange={(e) => setPriority(e.target.value as Priority | "")} aria-label="Priority">
          <option value="">Priority (required)…</option>
          <option value="mvp">MVP</option>
          <option value="later">Later</option>
        </select>
      )}
      <div className="actions">
        <button type="submit" disabled={!valid}>
          Add
        </button>
        <button type="button" className="secondary" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
