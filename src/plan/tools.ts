import { z } from "zod";
import type { PlanStore } from "./PlanStore";

export interface PlanUi {
  askQuestion(q: { question: string; choices?: string[] }): void;
}

export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: true;
}

/** Minimal shape of the (ESM) Agent SDK we need; injected to avoid a static import. */
export interface SdkLike {
  tool: (name: string, description: string, shape: any, handler: (args: any, extra: unknown) => Promise<any>) => any;
  createSdkMcpServer: (opts: { name: string; version?: string; tools: any[] }) => any;
}

const section = z.enum(["vision", "users", "features", "stack", "design", "decisions"]);
const priority = z.enum(["mvp", "later"]);
const verdict = z.enum(["solid", "concerns"]);

const shapes = {
  record_user_idea: {
    section,
    title: z.string().describe("Short title for the idea"),
    detail: z.string().describe("Your concise summary of the idea"),
    quote: z.string().describe("The user's own words, verbatim, that this idea comes from"),
    priority: priority.optional().describe("For features: mvp or later. Always set it for features."),
  },
  review_idea: {
    id: z.string().describe("Id of a captured (user) item, e.g. F1"),
    verdict,
    concerns: z.array(z.string()).describe("Concrete concerns; empty if solid"),
    conflictsWith: z.array(z.string()).describe("Ids of items this conflicts with; empty if none"),
  },
  propose_item: {
    section,
    title: z.string(),
    detail: z.string(),
    priority: priority.optional(),
  },
  update_item_detail: {
    id: z.string().describe("Id of a captured or proposed item"),
    title: z.string().optional(),
    detail: z.string().optional(),
    priority: priority.optional(),
  },
  ask_question: {
    question: z.string(),
    choices: z.array(z.string()).optional().describe("Optional suggested answers shown as buttons"),
  },
  advance_stage: {},
  get_plan: {},
} as const;

const descriptions: Record<keyof typeof shapes, string> = {
  record_user_idea:
    "Record an idea that came from the USER, in their own words. Always include the verbatim quote. The item is left as 'captured', awaiting the user's confirmation; you cannot accept it.",
  review_idea:
    "Attach your review (solid or concerns, with concrete concerns and conflicting item ids) to a captured user idea. Does not change its status.",
  propose_item:
    "Propose a NEW item of your own for the plan. It is left as 'proposed'; only the user can accept it. Fails if the user previously rejected or superseded an item with the same title - do not re-propose those.",
  update_item_detail:
    "Revise the title, detail or priority of a captured or proposed item. Cannot touch accepted, rejected, parked or superseded items.",
  ask_question:
    "Show the user a question (optionally with suggested choices). After calling it, end your turn and wait for their reply.",
  advance_stage:
    "Move to the next planning stage if the current stage's checklist is satisfied; otherwise returns what is missing.",
  get_plan: "Read the current plan: stage and all items with status, origin, priority, review and supersededBy.",
};

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

type Args<K extends keyof typeof shapes> = z.infer<z.ZodObject<(typeof shapes)[K]>>;

export function planToolHandlers(store: PlanStore, ui: PlanUi) {
  const guard =
    <A>(fn: (a: A) => ToolResult) =>
    async (a: A): Promise<ToolResult> => {
      try {
        return fn(a);
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
    };

  return {
    record_user_idea: guard((a: Args<"record_user_idea">) => {
      const it = store.addCaptured(a.section, a.title, a.detail, a.quote, a.priority);
      return ok(`Recorded ${it.id} (captured, awaiting user confirmation).`);
    }),
    review_idea: guard((a: Args<"review_idea">) => {
      store.setReview(a.id, { verdict: a.verdict, concerns: a.concerns, conflictsWith: a.conflictsWith });
      return ok(`Review saved on ${a.id}.`);
    }),
    propose_item: guard((a: Args<"propose_item">) => {
      const t = norm(a.title);
      const blocked = store
        .get()
        .items.find((i) => (i.status === "rejected" || i.status === "superseded") && norm(i.title) === t);
      if (blocked) {
        return fail(`The user already ${blocked.status} "${blocked.title}" (${blocked.id}). Do not re-propose it.`);
      }
      const it = store.addProposed(a.section, a.title, a.detail, a.priority);
      return ok(`Proposed ${it.id} (awaiting user decision).`);
    }),
    update_item_detail: guard((a: Args<"update_item_detail">) => {
      const { id, ...patch } = a;
      store.updateDetail(id, patch);
      return ok(`Updated ${id}.`);
    }),
    ask_question: guard((a: Args<"ask_question">) => {
      ui.askQuestion({ question: a.question, ...(a.choices ? { choices: a.choices } : {}) });
      return ok("Question shown. End your turn and wait for the user's reply.");
    }),
    advance_stage: guard((_a: Args<"advance_stage">) => {
      const r = store.advanceStage();
      return r.ok ? ok(`Advanced to stage: ${r.stage}.`) : fail(`Cannot advance. Missing: ${r.missing.join("; ")}`);
    }),
    get_plan: guard((_a: Args<"get_plan">) => {
      const p = store.get();
      const items = p.items.map((i) => ({
        id: i.id,
        section: i.section,
        title: i.title,
        detail: i.detail,
        origin: i.origin,
        status: i.status,
        priority: i.priority,
        review: i.review,
        supersededBy: i.supersededBy,
      }));
      return ok(JSON.stringify({ stage: p.stage, items }, null, 2));
    }),
  };
}

export function createPlanServer(sdk: SdkLike, store: PlanStore, ui: PlanUi) {
  const handlers = planToolHandlers(store, ui) as Record<keyof typeof shapes, (a: any) => Promise<ToolResult>>;
  const tools = (Object.keys(shapes) as (keyof typeof shapes)[]).map((name) =>
    sdk.tool(name, descriptions[name], shapes[name], (args) => handlers[name](args)),
  );
  return sdk.createSdkMcpServer({ name: "plan", version: "1.0.0", tools });
}
