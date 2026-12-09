import type { Item, Plan } from "../../src/plan/types";
import { ConfirmButton } from "./ConfirmButton";
import { fontStack, hexCodes, typographyFonts } from "./design";
import { post } from "./vscodeApi";

export function ItemCard({ item, plan, locked }: { item: Item; plan: Plan; locked: boolean }) {
  const open = item.status === "captured" || item.status === "proposed";
  const fonts = item.section === "design" ? typographyFonts(item.title) : undefined;
  const swatches = item.section === "design" ? hexCodes(item.detail) : [];
  const concerns = item.review?.verdict === "concerns" ? item.review.concerns : [];

  return (
    <article className={`card status-${item.status}`}>
      <header>
        <span className="id">{item.id}</span>
        <span className="title">{item.title}</span>
        {item.priority && <span className="badge">{item.priority}</span>}
        <span className={`badge status`}>{item.status}</span>
      </header>
      {item.detail && (
        <p className="detail" style={fonts?.length ? { fontFamily: fontStack(fonts) } : undefined}>
          {item.detail}
        </p>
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
      {open && !locked && (
        <footer className="actions">
          <ConfirmButton item={item} plan={plan} label="✓ Accept" />
          <button className="secondary" onClick={() => post({ type: "decide", id: item.id, status: "rejected" })}>
            ✗ Reject
          </button>
          <button className="secondary" onClick={() => post({ type: "decide", id: item.id, status: "parked" })}>
            Park
          </button>
        </footer>
      )}
    </article>
  );
}
