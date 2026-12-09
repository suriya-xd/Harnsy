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

let calls: Call[];
let scripts: Script[];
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
    ]) {
      expect(p.toLowerCase()).toContain(k.toLowerCase());
    }
  });
});
