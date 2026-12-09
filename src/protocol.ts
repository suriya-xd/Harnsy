// Messages between the extension host (PlanPanel) and the webview. Type-only so
// the webview bundle can import it without pulling in host code.
import type { Plan, Section } from "./plan/types";
import type { SessionEvent } from "./session/IdeationSession";

export type HostToWebview =
  | { type: "plan"; plan: Plan }
  | { type: "event"; event: SessionEvent }
  | { type: "busy"; busy: boolean };

export type Decision = "accepted" | "rejected" | "parked";

export type WebviewToHost =
  | { type: "send"; text: string }
  | { type: "decide"; id: string; status: Decision; supersede?: string[] }
  | { type: "addItem"; section: Section; title: string; detail: string }
  | { type: "signOff" }
  | { type: "reopen" }
  | { type: "interrupt" }
  | { type: "ready" };
