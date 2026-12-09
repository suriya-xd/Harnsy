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
  /** code "auth": the API key was rejected. */
  | { kind: "error"; message: string; code?: "auth" };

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
  /** The saved session id could not be resumed and was dropped; forget it. */
  onSessionReset?: () => void;
}

const PREFIX = "mcp__plan__";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const AUTH_RE = /\b401\b|authenticat|invalid[ -]?(x-)?api[ -]?key/i;
const RESET_NOTE = " (Could not resume the previous conversation; your next message starts a fresh one with the current plan.)";

interface Active {
  query: QueryLike;
  queue: InputQueue;
  /** Serialises pushes so the async snapshot always precedes user text. */
  chain: Promise<void>;
  /** This query was started with options.resume. */
  resumed: boolean;
  /** A system/init message has arrived. */
  initSeen: boolean;
  /** User messages pushed whose result has not arrived yet. */
  openTurns: number;
  /** Turns whose messages and result are dropped because the user interrupted them. */
  suppressTurns: number;
  /** An assistant message in the current turn reported authentication_failed. */
  authFailed: boolean;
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
      a.openTurns++;
      a.chain = a.chain.then(() => a.queue.push(text));
    } else {
      // New query: merge snapshot and text into one user message so the model runs a single turn.
      this.ensureActive(text);
    }
  }

  /** Stops the turn in flight; everything that turn still sends, including its result, is dropped. */
  async interrupt(): Promise<void> {
    const a = this.active;
    if (a && a.openTurns > a.suppressTurns) a.suppressTurns++;
    try {
      await a?.query.interrupt?.();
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
    const active: Active = {
      query,
      queue,
      chain: Promise.resolve(),
      resumed: !!this.lastSessionId,
      initSeen: false,
      openTurns: 1,
      suppressTurns: 0,
      authFailed: false,
    };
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
          : "\n\nContinue the interview.";
    return `Current plan snapshot:\n${r.content[0].text}${tail}`;
  }

  /** Pump SDK messages into events until the stream ends or throws; a failed query is dropped. */
  private async pump(active: Active): Promise<void> {
    try {
      for await (const msg of active.query) {
        if (this.active !== active) return;
        this.handle(active, msg);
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
    this.emitError(message + (this.resetIfStaleResume(active) ? RESET_NOTE : ""));
  }

  private emitError(message: string, auth = AUTH_RE.test(message)): void {
    this.deps.onEvent({ kind: "error", message, ...(auth ? { code: "auth" as const } : {}) });
  }

  /** A resumed query that fails before init means the saved id is unusable: drop it so the next query starts fresh. */
  private resetIfStaleResume(active: Active): boolean {
    if (!active.resumed || active.initSeen || !this.lastSessionId) return false;
    this.lastSessionId = undefined;
    this.deps.onSessionReset?.();
    return true;
  }

  private handle(active: Active, msg: SDKMessage): void {
    const { onEvent, onSessionId } = this.deps;
    const m = msg as any;
    if (m.type === "system" && m.subtype === "init") {
      active.initSeen = true;
      this.lastSessionId = m.session_id;
      onSessionId(m.session_id);
    } else if (m.type === "assistant") {
      if (m.error === "authentication_failed") active.authFailed = true;
      // An interrupted turn's leftovers and the CLI's own error text ("run /login") are not shown.
      if (active.suppressTurns > 0 || m.error) return;
      for (const b of m.message?.content ?? []) {
        if (b.type === "text" && b.text) onEvent({ kind: "assistant_text", text: b.text });
        else if (b.type === "tool_use") onEvent({ kind: "tool_chip", name: String(b.name).replace(PREFIX, "") });
      }
    } else if (m.type === "result") {
      if (active.openTurns > 0) active.openTurns--;
      const authFailed = active.authFailed;
      active.authFailed = false;
      if (active.suppressTurns > 0) {
        active.suppressTurns--;
        return;
      }
      const isError = m.is_error || String(m.subtype).startsWith("error_") || authFailed;
      if (!isError) return onEvent({ kind: "turn_end" });
      const detail = String(m.errors?.length ? m.errors.join("; ") : m.result ?? m.subtype);
      const reset = this.resetIfStaleResume(active);
      this.emitError(detail + (reset ? RESET_NOTE : ""), authFailed || AUTH_RE.test(detail));
    }
  }
}
