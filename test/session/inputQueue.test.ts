import { describe, it, expect } from "vitest";
import { InputQueue } from "../../src/session/inputQueue";

describe("InputQueue", () => {
  it("yields pushed messages in order and ends on close", async () => {
    const q = new InputQueue();
    q.push("a");
    q.push("b");
    const it = q[Symbol.asyncIterator]();
    const first = await it.next();
    expect(first.value).toEqual({ type: "user", message: { role: "user", content: "a" }, parent_tool_use_id: null });
    const pending = it.next(); // buffered "b"
    expect((await pending).value.message.content).toBe("b");
    const waiting = it.next(); // nothing buffered: must wait
    q.push("c");
    expect((await waiting).value.message.content).toBe("c");
    const end = it.next();
    q.close();
    expect((await end).done).toBe(true);
    q.push("ignored");
    expect((await it.next()).done).toBe(true);
  });
});
