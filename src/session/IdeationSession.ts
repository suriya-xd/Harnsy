import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { PlanStore } from "../plan/PlanStore";
import { createPlanServer, planToolHandlers, type SdkLike } from "../plan/tools";
import { InputQueue } from "./inputQueue";
import { buildSystemPrompt } from "./systemPrompt";

export type SessionEvent =
  | { kind: "assistant_text"; text: string }
  | { kind: "tool_chip"; name: string }
  | { kind: "question"; question: string; choices?: string[] }
  | { kind: "turn_end" }
  | { kind: "error"; message: string };

interface QueryLike extends AsyncIterable<SDKMessage> {
  interrupt?(): Promise<void>;
  close?(): void;
}

export interface SessionSdk extends SdkLike {
  query: (params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => QueryLike;
}

export interface IdeationDeps {
  sdk: SessionSdk;
  store: PlanStore;
  apiKey: string;
  cwd: string;
  resumeId?: string;
  onEvent: (e: SessionEvent) => void;
  onSessionId: (id: string) => void;
}

const PREFIX = "mcp__plan__";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Active {
  query: QueryLike;
  queue: InputQueue;
  /** Serialises pushes so the async snapshot always precedes user text. */
  chain: Promise<void>;
}

export class IdeationSession {
  private active: Active | null = null;
  private lastSessionId: string | undefined;
  private disposed = false;

  constructor(private readonly deps: IdeationDeps) {
    this.lastSessionId = deps.resumeId;
  }

  start(): void {
    if (this.disposed) return;
    this.ensureActive();
  }

  send(text: string): void {
    if (this.disposed) return;
    if (this.active) {
      const a = this.active;
      a.chain = a.chain.then(() => a.queue.push(text));
    } else {
      // New query: merge snapshot and text into one user message so the model runs a single turn.
      this.ensureActive(text);
    }
  }

  async interrupt(): Promise<void> {
    try {
      await this.active?.query.interrupt?.();
    } catch (e) {
      this.deps.onEvent({ kind: "error", message: errText(e) });
    }
  }

  dispose(): void {
    this.disposed = true;
    const a = this.active;
    this.active = null;
    a?.queue.close();
    try {
      a?.query.close?.();
    } catch {
      /* already closed */
    }
  }

  private ensureActive(firstText?: string): Active {
    if (this.active) return this.active;
    const { sdk, store, apiKey, cwd, onEvent } = this.deps;
    const queue = new InputQueue();
    const server = createPlanServer(sdk, store, {
      askQuestion: (q) => onEvent({ kind: "question", question: q.question, ...(q.choices ? { choices: q.choices } : {}) }),
    });
    const options: Options = {
      model: "claude-opus-5-5",
      systemPrompt: buildSystemPrompt(),
      tools: [],
      settingSources: [],
      mcpServers: { plan: server },
      allowedTools: [`${PREFIX}*`],
      canUseTool: async (toolName, input) =>
        toolName.startsWith(PREFIX)
          ? { behavior: "allow", updatedInput: input }
          : { behavior: "deny", message: "Ideation can only use plan tools." },
      env: { ...process.env, ANTHROPIC_API_KEY: apiKey },
      cwd,
      ...(this.lastSessionId ? { resume: this.lastSessionId } : {}),
    };
    const query = sdk.query({ prompt: queue, options });
    const active: Active = { query, queue, chain: Promise.resolve() };
    active.chain = this.snapshotMessage(firstText).then(
      (t) => queue.push(t),
      (e) => {
        if (this.active === active) this.fail(active, errText(e));
      },
    );
    this.active = active;
    void this.pump(active);
    return active;
  }

  /** Snapshot text built by the get_plan tool handler, so the JSON logic lives in one place. */
  private async snapshotMessage(firstText?: string): Promise<string> {
    const { store } = this.deps;
    const r = await planToolHandlers(store, { askQuestion: () => {} }).get_plan({});
    const tail =
      firstText !== undefined
        ? `\n\n${firstText}`
        : store.get().items.length === 0
          ? "\n\nBegin the interview."
          : "";
    return `Current plan snapshot:\n${r.content[0].text}${tail}`;
  }

  /** Pump SDK messages into events until the stream ends or throws; a failed query is dropped. */
  private async pump(active: Active): Promise<void> {
    try {
      for await (const msg of active.query) {
        if (this.active !== active) return;
        this.handle(msg);
      }
      if (this.active === active) this.fail(active, "Session ended unexpectedly.");
    } catch (e) {
      if (this.active === active) this.fail(active, errText(e));
    }
  }

  private fail(active: Active, message: string): void {
    this.active = null;
    active.queue.close();
    try {
      active.query.close?.();
    } catch {
      /* ignore */
    }
    this.deps.onEvent({ kind: "error", message });
  }

  private handle(msg: SDKMessage): void {
    const { onEvent, onSessionId } = this.deps;
    const m = msg as any;
    if (m.type === "system" && m.subtype === "init") {
      this.lastSessionId = m.session_id;
      onSessionId(m.session_id);
    } else if (m.type === "assistant") {
      for (const b of m.message?.content ?? []) {
        if (b.type === "text" && b.text) onEvent({ kind: "assistant_text", text: b.text });
        else if (b.type === "tool_use") onEvent({ kind: "tool_chip", name: String(b.name).replace(PREFIX, "") });
      }
    } else if (m.type === "result") {
      if (m.is_error || String(m.subtype).startsWith("error_")) {
        const detail = m.errors?.length ? m.errors.join("; ") : m.result ?? m.subtype;
        onEvent({ kind: "error", message: String(detail) });
      } else onEvent({ kind: "turn_end" });
    }
  }
}
