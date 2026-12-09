// Pure view-state reducer for the webview. No DOM, no host code.
import type { HostToWebview } from "../../src/protocol";
import type { Item, Plan } from "../../src/plan/types";

export type ChatEntry =
  | { role: "user"; text: string }
  | {
      role: "assistant";
      text: string;
      tools: string[];
      done: boolean;
      /** Items this turn captured with a solid verdict; offered an inline Confirm. */
      confirmIds?: string[];
    }
  | { role: "error"; text: string };

export interface ViewState {
  plan?: Plan;
  messages: ChatEntry[];
  busy: boolean;
  pendingQuestion?: { question: string; choices?: string[] };
  /** Ids that were captured with a solid verdict when the current turn began (user send or previous turn end). */
  baselineSolid?: string[];
}

/** Local action: the user sent a chat message (the host is told separately). */
export type LocalAction = { type: "userSent"; text: string };

export const initialState: ViewState = { messages: [], busy: false };

type Assistant = Extract<ChatEntry, { role: "assistant" }>;

const isSolidCaptured = (i: Item) => i.status === "captured" && i.review?.verdict === "solid";
const solidIds = (plan?: Plan) => plan?.items.filter(isSolidCaptured).map((i) => i.id) ?? [];

/** Returns state with the open assistant entry updated (created if none is open). */
function withOpenAssistant(state: ViewState, update: (a: Assistant) => Assistant): ViewState {
  const last = state.messages.at(-1);
  if (last?.role === "assistant" && !last.done) {
    return { ...state, messages: [...state.messages.slice(0, -1), update(last)] };
  }
  return { ...state, messages: [...state.messages, update({ role: "assistant", text: "", tools: [], done: false })] };
}

const closeOpen = (state: ViewState): ViewState => {
  const last = state.messages.at(-1);
  return last?.role === "assistant" && !last.done
    ? { ...state, messages: [...state.messages.slice(0, -1), { ...last, done: true }] }
    : state;
};

const appendText = (a: string, b: string) => (a ? `${a}\n\n${b}` : b);

export function reduce(state: ViewState, msg: HostToWebview | LocalAction): ViewState {
  switch (msg.type) {
    case "plan":
      return { ...state, plan: msg.plan, baselineSolid: state.baselineSolid ?? solidIds(msg.plan) };
    case "busy":
      return { ...state, busy: msg.busy };
    case "userSent":
      return {
        ...closeOpen(state),
        messages: [...closeOpen(state).messages, { role: "user", text: msg.text }],
        pendingQuestion: undefined,
        baselineSolid: solidIds(state.plan),
      };
    case "event": {
      const e = msg.event;
      switch (e.kind) {
        case "assistant_text":
          return withOpenAssistant(state, (a) => ({ ...a, text: appendText(a.text, e.text) }));
        case "tool_chip":
          return withOpenAssistant(state, (a) => ({ ...a, tools: [...a.tools, e.name] }));
        case "question":
          return {
            ...withOpenAssistant(state, (a) => ({ ...a, text: appendText(a.text, e.question) })),
            pendingQuestion: { question: e.question, ...(e.choices ? { choices: e.choices } : {}) },
          };
        case "turn_end": {
          const confirmIds = confirmCandidates(state.plan, state.baselineSolid ?? []);
          const last = state.messages.at(-1);
          const hasOpen = last?.role === "assistant" && !last.done;
          const next =
            hasOpen || confirmIds.length
              ? withOpenAssistant(state, (a) => ({ ...a, done: true, ...(confirmIds.length ? { confirmIds } : {}) }))
              : state;
          return { ...next, baselineSolid: solidIds(state.plan) };
        }
        case "error":
          return { ...closeOpen(state), messages: [...closeOpen(state).messages, { role: "error", text: e.message }] };
      }
    }
  }
  return state;
}

/**
 * Items that are captured with a solid verdict now but were not at the start of the turn:
 * new ideas, and revised ideas whose review turned solid.
 */
export function confirmCandidates(plan: Plan | undefined, baselineSolid: string[]): string[] {
  const before = new Set(baselineSolid);
  return (plan?.items ?? []).filter((i) => isSolidCaptured(i) && !before.has(i.id)).map((i) => i.id);
}

/**
 * Of a chat entry's Confirm ids, the items still captured. Features without a priority cannot
 * pass the features checklist, so they are listed apart and get no inline Confirm.
 */
export function confirmableItems(ids: string[], plan: Plan): { ready: Item[]; needPriority: Item[] } {
  const items = ids
    .map((id) => plan.items.find((i) => i.id === id))
    .filter((i): i is Item => i?.status === "captured");
  const lacks = (i: Item) => i.section === "features" && !i.priority;
  return { ready: items.filter((i) => !lacks(i)), needPriority: items.filter(lacks) };
}

/** The item's conflictsWith ids that are currently accepted (others are ignored). */
export function acceptedConflicts(item: Item, plan: Plan): string[] {
  const conflicts = item.review?.conflictsWith ?? [];
  return conflicts.filter((id) => plan.items.some((i) => i.id === id && i.status === "accepted"));
}
