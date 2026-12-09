import { describe, it, expect, beforeEach, vi } from "vitest";
import { PlanStore } from "../../src/plan/PlanStore";
import { MemFs } from "../plan/memFs";
import { IdeationSession, type SessionEvent } from "../../src/session/IdeationSession";
import { buildSystemPrompt } from "../../src/session/systemPrompt";

type Script = (any | Error)[];
interface Call {
  prompt: AsyncIterable<any>;
  options: any;
  q: { interrupt: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
}

/** A stream the test feeds message by message. */
class Channel {
  private buf: any[] = [];
  private wake?: () => void;
  private ended = false;
  push(m: any) {
    this.buf.push(m);
    this.wake?.();
  }
  end() {
    this.ended = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.buf.length) {
        const m = this.buf.shift();
        if (m instanceof Error) throw m;
        yield m;
      }
      if (this.ended) return;
      await new Promise<void>((r) => (this.wake = r));
    }
  }
}

let calls: Call[];
let scripts: (Script | Channel)[];
let resets: number;
let events: SessionEvent[];
let ids: string[];
let store: PlanStore;

function makeSdk() {
  return {
    tool: (name: string, description: string, shape: any, handler: any) => ({ name, description, shape, handler }),
    createSdkMcpServer: (o: any) => ({ type: "sdk", ...o }),
    query: ({ prompt, options }: any) => {
      const script = scripts.shift() ?? [];
      // Like a real stream, stay open after the script unless it ends with "END" (or throws).
      let release!: () => void;
      const closed = new Promise<void>((r) => (release = r));
      const q = {
        interrupt: vi.fn(async () => {}),
        close: vi.fn(() => release()),
        async *[Symbol.asyncIterator]() {
          if (script instanceof Channel) {
            yield* script;
            return;
          }
          for (const m of script) {
            if (m instanceof Error) throw m;
            if (m === "END") return;
            yield m;
          }
          await closed;
        },
      };
      calls.push({ prompt, options, q });
      return q;
    },
  };
}

function make(resumeId?: string) {
  return new IdeationSession({
    sdk: makeSdk() as any,
    store,
    apiKey: "sk-test",
    cwd: "/proj",
    resumeId,
    onEvent: (e) => events.push(e),
    onSessionId: (id) => ids.push(id),
    onSessionReset: () => resets++,
  });
}

const take = async (c: Call, n: number) => {
  const it = c.prompt[Symbol.asyncIterator]();
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push((await it.next()).value.message.content);
  return out;
};

beforeEach(async () => {
  calls = [];
  scripts = [];
  events = [];
  ids = [];
  resets = 0;
  store = new PlanStore("/proj", new MemFs());
  await store.create("Demo");
});

describe("IdeationSession", () => {
  it("emits sessionId from init", async () => {
    scripts.push([{ type: "system", subtype: "init", session_id: "S1" }]);
    make().start();
    await vi.waitFor(() => expect(ids).toEqual(["S1"]));
  });

  it("maps text and tool_use to events (prefix stripped); result success -> turn_end", async () => {
    scripts.push([
      {
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "Hello" },
            { type: "tool_use", name: "mcp__plan__record_user_idea", input: {} },
          ],
        },
      },
      { type: "result", subtype: "success", is_error: false, result: "x" },
    ]);
    const s = make();
    s.start();
    await vi.waitFor(() => expect(events.some((e) => e.kind === "turn_end")).toBe(true));
    expect(events).toEqual([
      { kind: "assistant_text", text: "Hello" },
      { kind: "tool_chip", name: "record_user_idea" },
      { kind: "turn_end" },
    ]);
    s.dispose();
  });

  it("result with error subtype or is_error becomes error event", async () => {
    scripts.push([
      { type: "result", subtype: "error_max_turns", is_error: true, errors: ["too many"] },
    ]);
    make().start();
    await vi.waitFor(() => expect(events.some((e) => e.kind === "error")).toBe(true));
    expect(events.find((e) => e.kind === "error")).toMatchObject({ message: expect.stringContaining("too many") });
  });

  it("builds options: tools off, plan-only canUseTool, env with key, process.env untouched", async () => {
    const before = process.env.ANTHROPIC_API_KEY;
    const s = make();
    s.start();
    const o = calls[0].options;
    expect(o.model).toBe("claude-opus-5-5");
    expect(o.tools).toEqual([]);
    expect(o.settingSources).toEqual([]);
    expect(o.allowedTools).toEqual(["mcp__plan__*"]);
    expect(o.cwd).toBe("/proj");
    expect(o.mcpServers.plan.name).toBe("plan");
    expect(o.systemPrompt).toBe(buildSystemPrompt());
    expect(o.env.ANTHROPIC_API_KEY).toBe("sk-test");
    expect(process.env.ANTHROPIC_API_KEY).toBe(before);
    expect(await o.canUseTool("Bash", { command: "ls" }, {})).toEqual({
      behavior: "deny",
      message: "Ideation can only use plan tools.",
    });
    const input = {};
    expect(await o.canUseTool("mcp__plan__get_plan", input, {})).toEqual({ behavior: "allow", updatedInput: input });
    s.dispose();
  });

  it("ask_question tool becomes a question event", async () => {
    const s = make();
    s.start();
    const tools = calls[0].options.mcpServers.plan.tools;
    await tools.find((t: any) => t.name === "ask_question").handler({ question: "Who?", choices: ["a", "b"] });
    expect(events).toEqual([{ kind: "question", question: "Who?", choices: ["a", "b"] }]);
    s.dispose();
  });

  it("first message contains plan snapshot (+ begin hint when empty), then user text", async () => {
    const s = make();
    s.start();
    const [first] = await take(calls[0], 1);
    expect(first).toContain("Current plan snapshot:\n");
    expect(first).toContain('"stage"');
    expect(first).toContain("Begin the interview.");
    s.dispose();
  });

  it("no begin hint when plan has items; snapshot sent once per query only", async () => {
    store.addProposed("vision", "V", "d");
    const s = make();
    s.start();
    s.send("one");
    s.send("two");
    const msgs = await take(calls[0], 3);
    expect(msgs[0]).toContain("Current plan snapshot:");
    expect(msgs[0]).not.toContain("Begin the interview.");
    expect(msgs[0].endsWith("\n\nContinue the interview.")).toBe(true);
    expect(msgs.slice(1)).toEqual(["one", "two"]);
    expect(calls).toHaveLength(1);
    s.dispose();
  });

  it("resumeId is passed to the first query", () => {
    const s = make("OLD");
    s.start();
    expect(calls[0].options.resume).toBe("OLD");
    s.dispose();
  });

  it("query throwing emits error, and next send restarts with resume id and snapshot", async () => {
    scripts.push([{ type: "system", subtype: "init", session_id: "S1" }, new Error("boom")]);
    const s = make();
    s.send("first");
    await vi.waitFor(() => expect(events.some((e) => e.kind === "error")).toBe(true));
    expect(events.find((e) => e.kind === "error")).toMatchObject({ message: expect.stringContaining("boom") });
    expect(calls).toHaveLength(1);
    store.addProposed("vision", "V", "d");
    s.send("second");
    expect(calls).toHaveLength(2);
    expect(calls[1].options.resume).toBe("S1");
    const it = calls[1].prompt[Symbol.asyncIterator]();
    const a = (await it.next()).value.message.content as string;
    expect(a).toContain("Current plan snapshot:");
    expect(a).toContain('"V"');
    expect(a.endsWith("\n\nsecond")).toBe(true);
    // exactly one user message was pushed
    s.dispose();
    expect((await it.next()).done).toBe(true);
    expect(events.filter((e) => e.kind === "error")).toHaveLength(1);
    s.dispose();
  });

  it("stream ending unexpectedly emits error and restarts on next send", async () => {
    scripts.push(["END"]);
    const s = make();
    s.send("x");
    await vi.waitFor(() => expect(events.some((e) => e.kind === "error")).toBe(true));
    s.send("y");
    expect(calls).toHaveLength(2);
    s.dispose();
  });

  it("interrupt calls query.interrupt; dispose closes queue and query without error events", async () => {
    const s = make();
    s.start();
    await s.interrupt();
    expect(calls[0].q.interrupt).toHaveBeenCalled();
    s.dispose();
    expect(calls[0].q.close).toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 10));
    expect(events.filter((e) => e.kind === "error")).toHaveLength(0);
    await expect(s.interrupt()).resolves.toBeUndefined();
  });

  it("stale query events are not duplicated after restart", async () => {
    scripts.push([new Error("boom")]);
    scripts.push([{ type: "assistant", message: { content: [{ type: "text", text: "T" }] } }]);
    const s = make();
    s.send("a");
    await vi.waitFor(() => expect(events.some((e) => e.kind === "error")).toBe(true));
    s.send("b");
    await vi.waitFor(() => expect(events.some((e) => e.kind === "assistant_text")).toBe(true));
    expect(events.filter((e) => e.kind === "assistant_text")).toHaveLength(1);
    s.dispose();
  });
});

describe("IdeationSession lifecycle guards", () => {
  it("send on a new query pushes exactly one message with snapshot and text", async () => {
    const s = make();
    s.send("hello there");
    const it = calls[0].prompt[Symbol.asyncIterator]();
    const m = (await it.next()).value.message.content as string;
    expect(m).toContain("Current plan snapshot:");
    expect(m).toContain("hello there");
    s.dispose();
    expect((await it.next()).done).toBe(true);
  });

  it("start() after dispose is a no-op", () => {
    const s = make();
    s.dispose();
    s.start();
    expect(calls).toHaveLength(0);
  });

  const failSecondGet = () => {
    const orig = store.get.bind(store);
    let n = 0;
    vi.spyOn(store, "get").mockImplementation(() => {
      if (++n === 2) throw new Error("snap fail");
      return orig();
    });
  };

  it("snapshot failure on a live query emits an error", async () => {
    failSecondGet();
    make().start();
    await vi.waitFor(() => expect(events).toEqual([{ kind: "error", message: "snap fail" }]));
  });

  it("snapshot failure after dispose emits nothing", async () => {
    failSecondGet();
    const s = make();
    s.start();
    s.dispose();
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual([]);
  });
});

describe("IdeationSession auth failures (#2)", () => {
  it("an authentication_failed assistant message plus error result gives one auth error, no raw text", async () => {
    scripts.push([
      { type: "system", subtype: "init", session_id: "S1" },
      { type: "assistant", error: "authentication_failed", message: { content: [{ type: "text", text: "Invalid API key · Please run /login" }] } },
      { type: "result", subtype: "success", is_error: true, result: "Invalid API key · Please run /login" },
    ]);
    make().start();
    await vi.waitFor(() => expect(events.some((e) => e.kind === "error")).toBe(true));
    expect(events).toEqual([{ kind: "error", message: expect.any(String), code: "auth" }]);
  });

  it("a result error mentioning 401 is an auth error", async () => {
    scripts.push([{ type: "result", subtype: "error_during_execution", is_error: true, errors: ["API Error: 401 unauthorized"] }]);
    make().start();
    await vi.waitFor(() => expect(events).toEqual([expect.objectContaining({ kind: "error", code: "auth" })]));
  });

  it("a thrown authentication error is an auth error; other errors are not", async () => {
    scripts.push([new Error("authentication_error: invalid x-api-key")]);
    const s = make();
    s.send("a");
    await vi.waitFor(() => expect(events).toEqual([expect.objectContaining({ kind: "error", code: "auth" })]));
    scripts.push([new Error("socket hang up")]);
    s.send("b");
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(events[1]).toEqual({ kind: "error", message: "socket hang up" });
  });
});

describe("IdeationSession stale resume (#3)", () => {
  it("a resumed query failing before init clears the resume id; the next send starts fresh", async () => {
    scripts.push([new Error("No conversation found with session ID: OLD")]);
    const s = make("OLD");
    s.send("hello");
    await vi.waitFor(() => expect(events.some((e) => e.kind === "error")).toBe(true));
    expect(resets).toBe(1);
    expect((events[0] as any).message).toMatch(/fresh/);
    s.send("again");
    expect(calls).toHaveLength(2);
    expect(calls[1].options.resume).toBeUndefined();
    const [first] = await take(calls[1], 1);
    expect(first).toContain("Current plan snapshot:");
    expect(first.endsWith("\n\nagain")).toBe(true);
    s.dispose();
  });

  it("a resumed query failing after init keeps the resume id", async () => {
    scripts.push([{ type: "system", subtype: "init", session_id: "OLD" }, new Error("boom")]);
    const s = make("OLD");
    s.send("hello");
    await vi.waitFor(() => expect(events.some((e) => e.kind === "error")).toBe(true));
    expect(resets).toBe(0);
    s.send("again");
    expect(calls[1].options.resume).toBe("OLD");
    s.dispose();
  });

  it("a fresh (not resumed) query failing before init does not reset", async () => {
    scripts.push([new Error("boom")]);
    make().send("x");
    await vi.waitFor(() => expect(events.some((e) => e.kind === "error")).toBe(true));
    expect(resets).toBe(0);
  });
});

describe("IdeationSession interrupt", () => {
  it("drops everything from the interrupted turn, including its error result", async () => {
    const ch = new Channel();
    scripts.push(ch);
    const s = make();
    s.start();
    await s.interrupt();
    ch.push({ type: "assistant", message: { content: [{ type: "text", text: "late" }] } });
    ch.push({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["aborted"] });
    s.send("next");
    ch.push({ type: "assistant", message: { content: [{ type: "text", text: "fresh" }] } });
    ch.push({ type: "result", subtype: "success", is_error: false, result: "" });
    await vi.waitFor(() => expect(events.some((e) => e.kind === "turn_end")).toBe(true));
    expect(events).toEqual([{ kind: "assistant_text", text: "fresh" }, { kind: "turn_end" }]);
    s.dispose();
  });

  it("an interrupt with no turn in flight does not swallow the next turn", async () => {
    const ch = new Channel();
    scripts.push(ch);
    const s = make();
    s.start();
    ch.push({ type: "result", subtype: "success", is_error: false, result: "" });
    await vi.waitFor(() => expect(events).toEqual([{ kind: "turn_end" }]));
    await s.interrupt();
    s.send("next");
    ch.push({ type: "result", subtype: "success", is_error: false, result: "" });
    await vi.waitFor(() => expect(events).toEqual([{ kind: "turn_end" }, { kind: "turn_end" }]));
    s.dispose();
  });
});

describe("buildSystemPrompt", () => {
  it("contains each rule and every stage checklist", () => {
    const p = buildSystemPrompt();
    for (const k of [
      "one question at a time",
      "record_user_idea",
      "review_idea",
      "Confirm",
      "never re-propose",
      "propose_item",
      "advance_stage",
      "never claim",
      "vision",
      "users",
      "features",
      "stack",
      "design",
      "review",
      "acceptance criterion",
      "Palette",
      // #1: features always get a priority
      "always set a priority",
      // #4: user decisions reach Claude
      "Plan changes since your last turn",
      "call get_plan at the start of a turn when unsure",
      // #5: the critique-then-confirm loop
      "concrete alternatives",
      "update_item_detail",
      "call review_idea again",
      "never treat a chat reply as acceptance",
      "Sign off & build",
    ]) {
      expect(p.toLowerCase()).toContain(k.toLowerCase());
    }
  });
});
