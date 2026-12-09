import { useEffect, useRef, useState, type Dispatch } from "react";
import { confirmableItems, type ChatEntry, type LocalAction, type ViewState } from "./state";
import type { HostToWebview } from "../../src/protocol";
import type { Plan } from "../../src/plan/types";
import { ConfirmButton } from "./ConfirmButton";
import { post } from "./vscodeApi";

type Props = { state: ViewState; dispatch: Dispatch<HostToWebview | LocalAction> };

export function Chat({ state, dispatch }: Props) {
  const [draft, setDraft] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const { messages, busy, pendingQuestion, plan } = state;
  const signedOff = plan?.stage === "signed_off";

  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [messages, pendingQuestion]);

  const send = (text: string) => {
    const t = text.trim();
    if (!t || busy || signedOff) return;
    dispatch({ type: "userSent", text: t });
    post({ type: "send", text: t });
  };

  return (
    <section className="chat">
      <div className="messages">
        {messages.length === 0 && <p className="muted">Claude will start the interview shortly.</p>}
        {messages.map((m, i) => (
          <Entry key={i} entry={m} plan={plan} />
        ))}
        {pendingQuestion?.choices?.length ? (
          <div className="choices">
            {pendingQuestion.choices.map((c) => (
              <button key={c} className="secondary" disabled={busy || signedOff} onClick={() => send(c)}>
                {c}
              </button>
            ))}
          </div>
        ) : null}
        {busy && <p className="muted thinking">Claude is thinking…</p>}
        <div ref={end} />
      </div>
      {signedOff && <p className="muted signed-off-note">Plan is signed off — Reopen ideation to change it.</p>}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
          setDraft("");
        }}
      >
        <textarea
          value={draft}
          placeholder={
            signedOff
              ? "Plan is signed off"
              : busy
                ? "Waiting for Claude…"
                : "Describe your idea or answer (Enter to send, Shift+Enter for a new line)"
          }
          disabled={busy || signedOff}
          rows={3}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Enter while an IME is composing confirms the composition; it must not send.
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        {busy ? (
          <button type="button" className="secondary" onClick={() => post({ type: "interrupt" })}>
            Stop
          </button>
        ) : (
          <button type="submit" disabled={!draft.trim() || signedOff}>
            Send
          </button>
        )}
      </form>
    </section>
  );
}

function Entry({ entry, plan }: { entry: ChatEntry; plan?: Plan }) {
  if (entry.role === "user") return <div className="msg user">{entry.text}</div>;
  if (entry.role === "error") return <div className="msg error">{entry.text}</div>;
  // Inline Confirm reads the latest plan, so it disappears once the item is decided.
  const { ready, needPriority } = plan ? confirmableItems(entry.confirmIds ?? [], plan) : { ready: [], needPriority: [] };
  return (
    <div className="msg assistant">
      {entry.tools.length > 0 && (
        <div className="chips">
          {entry.tools.map((t, i) => (
            <span key={i} className="chip">
              {t}
            </span>
          ))}
        </div>
      )}
      {entry.text && <div className="text">{entry.text}</div>}
      {plan &&
        ready.map((item) => (
          <div key={item.id} className="inline-confirm">
            <span>
              <b>{item.id}</b> {item.title}
            </span>
            <ConfirmButton item={item} plan={plan} label="Confirm" disabled={plan.stage === "signed_off"} />
          </div>
        ))}
      {needPriority.map((item) => (
        <div key={item.id} className="inline-confirm muted">
          <span>
            <b>{item.id}</b> {item.title}: choose MVP or Later on its card, then accept it there.
          </span>
        </div>
      ))}
    </div>
  );
}
