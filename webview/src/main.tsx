import { useEffect, useReducer } from "react";
import { createRoot } from "react-dom/client";
import type { HostToWebview } from "../../src/protocol";
import { Chat } from "./Chat";
import { PlanView } from "./PlanView";
import { initialState, reduce } from "./state";
import { post } from "./vscodeApi";
import "./styles.css";

function App() {
  const [state, dispatch] = useReducer(reduce, initialState);

  useEffect(() => {
    const onMessage = (e: MessageEvent<HostToWebview>) => dispatch(e.data);
    window.addEventListener("message", onMessage);
    post({ type: "ready" });
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <main className="layout">
      <Chat state={state} dispatch={dispatch} />
      {state.plan ? <PlanView plan={state.plan} /> : <section className="plan muted">Loading plan…</section>}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
