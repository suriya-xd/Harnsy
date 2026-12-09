import { useState } from "react";
import type { Item, Plan, Priority } from "../../src/plan/types";
import { ConfirmButton } from "./ConfirmButton";
import { fontStack, hexCodes, typographyFonts } from "./design";
import { post } from "./vscodeApi";

export function ItemCard({ item, plan, locked }: { item: Item; plan: Plan; locked: boolean }) {
  const [confirmReject, setConfirmReject] = useState(false);
  const open = item.status === "captured" || item.status === "proposed";
  const accepted = item.status === "accepted";
  const parked = item.status === "parked";
  const rejected = item.status === "rejected";
  const canPrioritise = item.section === "features" && (open || accepted) && !locked;
  const fonts = item.section === "design" ? typographyFonts(item.title, item.detail) : undefined;
  const swatches = item.section === "design" ? hexCodes(item.detail) : [];
  const concerns = item.review?.verdict === "concerns" ? item.review.concerns : [];
  const reject = () => post({ type: "decide", id: item.id, status: "rejected" });

  return (
    <article className={`card status-${item.status}`}>
      <header>
        <span className="id">{item.id}</span>
        <span className="title">{item.title}</span>
        {item.priority && !canPrioritise && <span className="badge">{item.priority}</span>}
        <span className={`badge status`}>{item.status}</span>
      </header>
      {item.detail && (
        <p className="detail">{item.detail}</p>
      )}
      {canPrioritise && <PriorityToggle item={item} />}
      {fonts && fonts.length > 0 && (
        <div className="fonts">
          {fonts.map((f) => (
            <span key={f} className="font-sample" style={{ fontFamily: fontStack([f]) }} title={`${f} (system font if not installed)`}>
              {f}
            </span>
          ))}
        </div>
      )}
      {swatches.length > 0 && (
        <div className="swatches">
          {swatches.map((hex, i) => (
            <span key={i} className="swatch" title={hex}>
              <span className="swatch-color" style={{ backgroundColor: hex }} />
              {hex}
            </span>
          ))}
        </div>
      )}
      {item.quote && <blockquote>“{item.quote}”</blockquote>}
      {concerns.length > 0 && (
        <ul className="concerns">
          {concerns.map((c, i) => (
            <li key={i}>⚠ {c}</li>
          ))}
        </ul>
      )}
      {item.supersededBy && <p className="muted">Superseded by {item.supersededBy}</p>}
      {!locked && confirmReject && (
        <footer className="actions">
          <span>Reject {item.id}?</span>
          <button
            onClick={() => {
              setConfirmReject(false);
              reject();
            }}
          >
            Yes
          </button>
          <button className="secondary" onClick={() => setConfirmReject(false)}>
            No
          </button>
        </footer>
      )}
      {!locked && !confirmReject && (open || accepted || parked) && (
        <footer className="actions">
          {(open || parked) && <ConfirmButton item={item} plan={plan} label="✓ Accept" />}
          {/* Rejecting something already accepted asks first. */}
          <button className="secondary" onClick={() => (accepted ? setConfirmReject(true) : reject())}>
            ✗ Reject
          </button>
          {!parked && (
            <button className="secondary" onClick={() => post({ type: "decide", id: item.id, status: "parked" })}>
              Park
            </button>
          )}
        </footer>
      )}
      {!locked && rejected && (
        <footer className="actions">
          <button
            className="secondary"
            title="Back to proposed, so you can decide again"
            onClick={() => post({ type: "restore", id: item.id })}
          >
            ↺ Restore
          </button>
        </footer>
      )}
    </article>
  );
}

/** MVP / Later toggle on feature cards: the user's click sets the priority, including on accepted items. */
function PriorityToggle({ item }: { item: Item }) {
  const set = (priority: Priority) => {
    if (item.priority !== priority) post({ type: "setPriority", id: item.id, priority });
  };
  return (
    <div className="actions priority-toggle" role="group" aria-label={`Priority of ${item.id}`}>
      {(["mvp", "later"] as const).map((p) => (
        <button key={p} className={item.priority === p ? "" : "secondary"} aria-pressed={item.priority === p} onClick={() => set(p)}>
          {p === "mvp" ? "MVP" : "Later"}
        </button>
      ))}
      {!item.priority && <span className="muted">needs a priority</span>}
    </div>
  );
}
