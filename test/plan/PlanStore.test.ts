import { describe, it, expect, beforeEach } from "vitest";
import { PlanStore, PlanLoadError } from "../../src/plan/PlanStore";
import { MemFs, SlowFs } from "./memFs";
import type { Item } from "../../src/plan/types";

const ROOT = "/proj";
const FILE = "/proj/.ideation/plan.json";
let fs: MemFs;
let store: PlanStore;

beforeEach(async () => {
  fs = new MemFs();
  store = new PlanStore(ROOT, fs);
  await store.create("Demo");
});

const acceptAll = (s: PlanStore, section: Parameters<PlanStore["addProposed"]>[0], title = "x", prio?: "mvp") => {
  const it = s.addProposed(section, title, "detail", prio);
  s.userDecide(it.id, "accepted");
  return it;
};

describe("PlanStore", () => {
  it("addProposed creates status proposed origin claude", () => {
    const i = store.addProposed("features", "Login", "d", "mvp");
    expect(i).toMatchObject({ id: "F1", status: "proposed", origin: "claude", priority: "mvp" });
  });
  it("addCaptured creates status captured origin user with quote", () => {
    const i = store.addCaptured("vision", "Goal", "d", "I want X");
    expect(i).toMatchObject({ id: "V1", status: "captured", origin: "user", quote: "I want X" });
  });
  it("ids use section prefixes and counters", () => {
    expect(store.addProposed("decisions", "a", "b").id).toBe("X1");
    expect(store.addProposed("decisions", "a", "b").id).toBe("X2");
    expect(store.addProposed("stack", "a", "b").id).toBe("S1");
    expect(store.addProposed("users", "a", "b").id).toBe("U1");
    expect(store.addProposed("design", "a", "b").id).toBe("D1");
  });
  it("claude-side mutations never produce accepted", () => {
    const c = store.addCaptured("vision", "v", "d", "q");
    const p = store.addProposed("features", "f", "d");
    store.setReview(c.id, { verdict: "solid", concerns: [], conflictsWith: [] });
    store.updateDetail(p.id, { title: "f2", detail: "d2", priority: "later" });
    store.advanceStage();
    for (const i of store.get().items) expect(["captured", "proposed"]).toContain(i.status);
  });
  it("setReview throws on non-captured item", () => {
    const p = store.addProposed("features", "f", "d");
    expect(() => store.setReview(p.id, { verdict: "solid", concerns: [], conflictsWith: [] })).toThrow();
  });
  it("updateDetail throws on accepted/rejected item", () => {
    const a = acceptAll(store, "vision");
    const r = store.addProposed("vision", "r", "d");
    store.userDecide(r.id, "rejected");
    expect(() => store.updateDetail(a.id, { detail: "n" })).toThrow();
    expect(() => store.updateDetail(r.id, { detail: "n" })).toThrow();
  });
  it("unknown id throws", () => {
    expect(() => store.updateDetail("Z9", {})).toThrow(/Z9/);
    expect(() => store.userDecide("Z9", "accepted")).toThrow();
  });
  it("userDecide only works on captured/proposed", () => {
    const a = acceptAll(store, "vision");
    store.userDecide(a.id, "rejected");
    expect(() => store.userDecide(a.id, "parked")).toThrow();
  });
  it("userDecide accepted with supersede marks targets superseded", () => {
    const old = acceptAll(store, "stack", "old");
    const nu = store.addProposed("stack", "new", "d");
    store.userDecide(nu.id, "accepted", { supersede: [old.id] });
    const items = store.get().items;
    expect(items.find((i) => i.id === old.id)).toMatchObject({ status: "superseded", supersededBy: nu.id });
    expect(items.find((i) => i.id === nu.id)!.status).toBe("accepted");
  });
  it("addUserItemDirect creates accepted user item", () => {
    expect(store.addUserItemDirect("features", "t", "d")).toMatchObject({ origin: "user", status: "accepted" });
  });
  it("advanceStage refuses with missing list", () => {
    store.get().stage = "features";
    const f = acceptAll(store, "features", "f");
    const r = store.advanceStage();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.missing.join()).toContain(f.id);
  });
  it("advanceStage moves to next stage when satisfied", () => {
    acceptAll(store, "vision");
    expect(store.advanceStage()).toEqual({ ok: true, stage: "users" });
    expect(store.get().stage).toBe("users");
  });
  it("advanceStage from review returns ok false", () => {
    store.get().stage = "review";
    const r = store.advanceStage();
    expect(r.ok).toBe(false);
    expect(store.get().stage).toBe("review");
  });
  it("signOff requires stage review and records acceptedIds", () => {
    const a = acceptAll(store, "vision");
    expect(() => store.signOff()).toThrow();
    store.get().stage = "review";
    const p = store.signOff();
    expect(p.stage).toBe("signed_off");
    expect(p.signOffs[0].acceptedIds).toEqual([a.id]);
  });
  it("signOff refuses while items are still undecided", () => {
    store.addProposed("vision", "x", "d");
    store.get().stage = "review";
    expect(() => store.signOff()).toThrow();
  });
  it("reopen sets stage review and plan becomes mutable", () => {
    store.get().stage = "review";
    store.signOff();
    store.reopen();
    expect(store.get().stage).toBe("review");
    expect(() => store.addProposed("vision", "x", "d")).not.toThrow();
  });
  it("userDecide lets the user demote accepted to rejected or parked, but not re-accept", () => {
    const a = acceptAll(store, "vision");
    const b = acceptAll(store, "vision", "y");
    store.userDecide(a.id, "rejected");
    store.userDecide(b.id, "parked");
    expect(store.get().items.map((i) => i.status)).toEqual(["rejected", "parked"]);
    const c = acceptAll(store, "vision", "z");
    expect(() => store.userDecide(c.id, "accepted")).toThrow();
    expect(() => store.userDecide(a.id, "accepted")).toThrow();
  });
  it("mutations throw while signed_off", () => {
    const a = acceptAll(store, "vision");
    store.get().stage = "review";
    store.signOff();
    expect(() => store.addProposed("vision", "x", "d")).toThrow(/signed/);
    expect(() => store.addCaptured("vision", "x", "d", "q")).toThrow();
    expect(() => store.addUserItemDirect("vision", "x", "d")).toThrow();
    expect(() => store.userDecide(a.id, "rejected")).toThrow();
    expect(() => store.advanceStage()).toThrow();
  });
  it("load of corrupt json renames to .bak-<ts> and throws PlanLoadError", async () => {
    await fs.writeFile(FILE, "{not json");
    const s2 = new PlanStore(ROOT, fs);
    await expect(s2.load()).rejects.toBeInstanceOf(PlanLoadError);
    expect(fs.files.has(FILE)).toBe(false);
    expect(fs.paths().some((p) => p.startsWith(FILE + ".bak-"))).toBe(true);
  });
  it("load of missing file throws PlanLoadError", async () => {
    await expect(new PlanStore("/other", fs).load()).rejects.toBeInstanceOf(PlanLoadError);
  });
  it("create refuses if plan.json exists", async () => {
    await expect(new PlanStore(ROOT, fs).create("Again")).rejects.toThrow(/exists/);
  });
  it("persist round-trips through load and leaves no temp files", async () => {
    store.addCaptured("vision", "v", "d", "q");
    acceptAll(store, "features", "f", "mvp");
    await store.flush();
    expect(fs.paths()).toEqual([FILE]);
    const s2 = new PlanStore(ROOT, fs);
    expect(await s2.load()).toEqual(store.get());
  });
  it("emits change on mutation and unsubscribes", () => {
    const seen: Item[][] = [];
    const off = store.onDidChange((p) => seen.push(p.items));
    store.addProposed("vision", "x", "d");
    off();
    store.addProposed("vision", "y", "d");
    expect(seen).toHaveLength(1);
  });
  it("userDecide rejects invalid supersede targets without mutating", () => {
    const acc = acceptAll(store, "stack", "old");
    const rej = store.addProposed("stack", "r", "d");
    store.userDecide(rej.id, "rejected");
    const cap = store.addCaptured("stack", "c", "d", "q");
    const nu = store.addProposed("stack", "new", "d");
    const before = JSON.stringify(store.get());
    expect(() => store.userDecide(nu.id, "accepted", { supersede: [nu.id] })).toThrow();
    expect(() => store.userDecide(nu.id, "accepted", { supersede: [rej.id] })).toThrow();
    expect(() => store.userDecide(nu.id, "accepted", { supersede: [cap.id] })).toThrow();
    expect(() => store.userDecide(nu.id, "accepted", { supersede: [acc.id, rej.id] })).toThrow();
    expect(() => store.userDecide(nu.id, "rejected", { supersede: [acc.id] })).toThrow();
    expect(() => store.userDecide(nu.id, "parked", { supersede: [acc.id] })).toThrow();
    expect(() => store.userDecide(nu.id, "accepted", { supersede: ["Z9"] })).toThrow();
    expect(JSON.stringify(store.get())).toBe(before);
  });
  it("userDecide cannot supersede an already-superseded item", () => {
    const old = acceptAll(store, "stack", "old");
    const a = store.addProposed("stack", "a", "d");
    store.userDecide(a.id, "accepted", { supersede: [old.id] });
    const b = store.addProposed("stack", "b", "d");
    expect(() => store.userDecide(b.id, "accepted", { supersede: [old.id] })).toThrow();
  });
  it("writes land in order even when earlier writes are slower", async () => {
    const slow = new SlowFs();
    const s = new PlanStore(ROOT, slow);
    await s.create("P");
    slow.landed.length = 0;
    slow.delays = [0, 30, 20, 10, 0]; // index 0 was create; the 4 mutations get 30/20/10/0ms
    for (let i = 0; i < 4; i++) s.addProposed("vision", `t${i}`, "d");
    await s.flush();
    expect(slow.landed).toEqual([1, 2, 3, 4]);
    expect(JSON.parse(slow.files.get(FILE)!).items).toHaveLength(4);
    expect(slow.paths()).toEqual([FILE]);
  });
  it("flush rejects after a failed write, and later writes still land", async () => {
    const slow = new SlowFs();
    const s = new PlanStore(ROOT, slow);
    await s.create("P"); // write #0
    slow.failOn.add(1);
    s.addProposed("vision", "lost?", "d"); // write #1 fails
    await expect(s.flush()).rejects.toThrow(/injected/);
    s.addProposed("vision", "kept", "d"); // write #2 succeeds
    await s.flush();
    const onDisk = JSON.parse(slow.files.get(FILE)!);
    expect(onDisk.items.map((i: Item) => i.title)).toEqual(["lost?", "kept"]);
  });
});

describe("PlanStore user-side priority (#1)", () => {
  it("addCaptured passes an optional priority through", () => {
    expect(store.addCaptured("features", "F", "d", "q", "mvp")).toMatchObject({ status: "captured", priority: "mvp" });
  });
  it("addUserItemDirect takes an optional priority", () => {
    expect(store.addUserItemDirect("features", "t", "d", "later")).toMatchObject({ status: "accepted", priority: "later" });
  });
  it("userSetPriority works on captured, proposed and accepted items", () => {
    const c = store.addCaptured("features", "c", "d", "q");
    const p = store.addProposed("features", "p", "d");
    const a = acceptAll(store, "features", "a");
    store.userSetPriority(c.id, "mvp");
    store.userSetPriority(p.id, "later");
    store.userSetPriority(a.id, "mvp");
    expect(store.get().items.map((i) => i.priority)).toEqual(["mvp", "later", "mvp"]);
  });
  it("userSetPriority lets an accepted user feature satisfy the features checklist", () => {
    store.get().stage = "features";
    const f = store.addUserItemDirect("features", "Mine", "criterion");
    expect(store.advanceStage().ok).toBe(false);
    store.userSetPriority(f.id, "mvp");
    expect(store.advanceStage()).toEqual({ ok: true, stage: "stack" });
  });
  it("userSetPriority refuses rejected/parked/superseded items, bad values and signed_off", () => {
    const r = store.addProposed("features", "r", "d");
    store.userDecide(r.id, "rejected");
    expect(() => store.userSetPriority(r.id, "mvp")).toThrow(/rejected/);
    const ok = store.addProposed("features", "ok", "d");
    expect(() => store.userSetPriority(ok.id, "soon" as any)).toThrow(/priority/);
    acceptAll(store, "vision");
    store.userDecide(ok.id, "accepted");
    store.get().stage = "review";
    store.signOff();
    expect(() => store.userSetPriority(ok.id, "later")).toThrow(/signed off/);
  });
});

describe("PlanStore user corrections (#6)", () => {
  it("parked items can be accepted or rejected", () => {
    const a = store.addProposed("vision", "a", "d");
    const b = store.addProposed("vision", "b", "d");
    store.userDecide(a.id, "parked");
    store.userDecide(b.id, "parked");
    store.userDecide(a.id, "accepted");
    store.userDecide(b.id, "rejected");
    expect(store.get().items.map((i) => i.status)).toEqual(["accepted", "rejected"]);
  });
  it("parked item accepted with supersede marks targets", () => {
    const old = acceptAll(store, "stack", "old");
    const p = store.addProposed("stack", "new", "d");
    store.userDecide(p.id, "parked");
    store.userDecide(p.id, "accepted", { supersede: [old.id] });
    expect(store.get().items[0]).toMatchObject({ status: "superseded", supersededBy: p.id });
  });
  it("userRestore moves a rejected item back to proposed, and nothing else", () => {
    const r = store.addCaptured("vision", "r", "d", "q");
    store.userDecide(r.id, "rejected");
    store.userRestore(r.id);
    expect(store.get().items[0].status).toBe("proposed");
    expect(() => store.userRestore(r.id)).toThrow(/rejected/);
    const a = acceptAll(store, "vision", "acc");
    expect(() => store.userRestore(a.id)).toThrow();
  });
  it("userRestore throws while signed_off", () => {
    const r = store.addProposed("vision", "r", "d");
    store.userDecide(r.id, "rejected");
    acceptAll(store, "vision");
    store.get().stage = "review";
    store.signOff();
    expect(() => store.userRestore(r.id)).toThrow(/signed off/);
  });
  it("demoting an accepted item restores the items it superseded", () => {
    const old1 = acceptAll(store, "stack", "o1");
    const old2 = acceptAll(store, "stack", "o2");
    const nu = store.addProposed("stack", "new", "d");
    store.userDecide(nu.id, "accepted", { supersede: [old1.id, old2.id] });
    store.userDecide(nu.id, "rejected");
    for (const id of [old1.id, old2.id]) {
      const i = store.get().items.find((x) => x.id === id)!;
      expect(i.status).toBe("accepted");
      expect(i.supersededBy).toBeUndefined();
    }
  });
  it("parking a superseding item also restores its targets", () => {
    const old = acceptAll(store, "stack", "o");
    const nu = store.addProposed("stack", "new", "d");
    store.userDecide(nu.id, "accepted", { supersede: [old.id] });
    store.userDecide(nu.id, "parked");
    expect(store.get().items[0]).toMatchObject({ status: "accepted" });
    expect(store.get().items[0].supersededBy).toBeUndefined();
  });
  it("rejected and superseded items still cannot be decided directly", () => {
    const r = store.addProposed("vision", "r", "d");
    store.userDecide(r.id, "rejected");
    expect(() => store.userDecide(r.id, "accepted")).toThrow();
    expect(() => store.userDecide(r.id, "parked")).toThrow();
    const p = store.addProposed("vision", "p", "d");
    store.userDecide(p.id, "parked");
    expect(() => store.userDecide(p.id, "parked")).toThrow();
  });
});

describe("PlanStore write retries (#9)", () => {
  it("retries a rename that fails with EPERM/EBUSY/EACCES and then lands", async () => {
    const slow = new SlowFs();
    const s = new PlanStore(ROOT, slow);
    await s.create("P");
    slow.renameFailures = ["EPERM", "EBUSY", "EACCES"];
    const errors: unknown[] = [];
    s.onWriteError((e) => errors.push(e));
    s.addProposed("vision", "t", "d");
    await s.flush();
    expect(JSON.parse(slow.files.get(FILE)!).items).toHaveLength(1);
    expect(errors).toEqual([]);
    expect(slow.renameAttempts).toBe(1 + 4); // create + 3 failures + success
  });
  it("gives up after 3 retries and reports through onWriteError", async () => {
    const slow = new SlowFs();
    const s = new PlanStore(ROOT, slow);
    await s.create("P");
    slow.renameFailures = ["EPERM", "EPERM", "EPERM", "EPERM"];
    const errors: Error[] = [];
    s.onWriteError((e) => errors.push(e));
    s.addProposed("vision", "t", "d");
    await expect(s.flush()).rejects.toThrow(/EPERM/);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toMatch(/EPERM/);
  });
  it("does not retry other errors, and reports a failed writeFile too", async () => {
    const slow = new SlowFs();
    const s = new PlanStore(ROOT, slow);
    await s.create("P");
    slow.renameFailures = ["ENOSPC"];
    const errors: Error[] = [];
    s.onWriteError((e) => errors.push(e));
    s.addProposed("vision", "a", "d");
    await expect(s.flush()).rejects.toThrow(/ENOSPC/);
    expect(slow.renameAttempts).toBe(2);
    slow.failOn.add(2);
    s.addProposed("vision", "b", "d");
    await expect(s.flush()).rejects.toThrow(/injected/);
    expect(errors).toHaveLength(2);
  });
});

describe("PlanStore deep validation on load (#10)", () => {
  const good = () => ({
    version: 1,
    projectName: "P",
    stage: "features",
    signOffs: [],
    items: [
      {
        id: "F1", section: "features", title: "t", detail: "d", origin: "user", status: "accepted",
        priority: "mvp", review: { verdict: "solid", concerns: [], conflictsWith: [] }, createdAt: "x",
      },
    ],
  });
  const loadWith = async (plan: unknown) => {
    await fs.writeFile(FILE, JSON.stringify(plan));
    return new PlanStore(ROOT, fs).load();
  };

  it("accepts a well-formed plan", async () => {
    await expect(loadWith(good())).resolves.toMatchObject({ projectName: "P" });
  });

  const bad: [string, (p: any) => void, RegExp][] = [
    ["bad stage", (p) => (p.stage = "done"), /stage/],
    ["signOffs not array", (p) => (p.signOffs = {}), /signOffs/],
    ["signOff entry malformed", (p) => (p.signOffs = [{ at: 1 }]), /signOffs/],
    ["item id not string", (p) => (p.items[0].id = 1), /id/],
    ["bad section", (p) => (p.items[0].section = "misc"), /section/],
    ["title missing", (p) => delete p.items[0].title, /title/],
    ["detail not string", (p) => (p.items[0].detail = null), /detail/],
    ["bad origin", (p) => (p.items[0].origin = "bot"), /origin/],
    ["bad status", (p) => (p.items[0].status = "done"), /status/],
    ["bad priority", (p) => (p.items[0].priority = "high"), /priority/],
    ["bad review verdict", (p) => (p.items[0].review.verdict = "meh"), /review/],
    ["review concerns not array", (p) => (p.items[0].review.concerns = "x"), /review/],
    ["duplicate ids", (p) => p.items.push({ ...p.items[0] }), /duplicate/],
    ["item not an object", (p) => (p.items[0] = "F1"), /item/],
  ];
  for (const [name, mutate, reason] of bad) {
    it(`rejects ${name} via the .bak path with a readable reason`, async () => {
      const p = good();
      mutate(p);
      const err = await loadWith(p).catch((e) => e);
      expect(err).toBeInstanceOf(PlanLoadError);
      expect(err.reason).toBe("corrupt");
      expect(err.message).toMatch(reason);
      expect(err.message).toContain(".bak-");
      expect(fs.files.has(FILE)).toBe(false);
    });
  }
});
