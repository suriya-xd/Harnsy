import { describe, it, expect, beforeEach } from "vitest";
import { PlanStore } from "../../src/plan/PlanStore";
import { UserChangeTracker } from "../../src/panel/planChanges";
import { MemFs } from "../plan/memFs";

let store: PlanStore;
let t: UserChangeTracker;
const user = (fn: () => void) => t.record(() => store.get(), fn);

beforeEach(async () => {
  store = new PlanStore("/proj", new MemFs());
  await store.create("Demo");
});

describe("UserChangeTracker (#4)", () => {
  it("is empty when nothing changed, and Claude's own changes are never reported", () => {
    t = new UserChangeTracker(store.get());
    store.addProposed("features", "Claude idea", "d"); // during Claude's turn
    t.turnEnded(store.get());
    expect(t.takePrefix(store.get())).toBe("");
  });

  it("reports accept, reject, park, user adds, priority, supersede and restore, then resets", () => {
    const f1 = store.addProposed("features", "a", "d");
    const f2 = store.addProposed("features", "b", "d");
    const f3 = store.addProposed("features", "c", "d");
    const s1 = store.addProposed("stack", "old", "d");
    store.userDecide(s1.id, "accepted");
    const s2 = store.addProposed("stack", "new", "d");
    const v1 = store.addProposed("vision", "v", "d");
    store.userDecide(v1.id, "rejected");
    t = new UserChangeTracker(store.get());
    user(() => store.userDecide(f1.id, "accepted"));
    user(() => store.userSetPriority(f1.id, "mvp"));
    user(() => store.userDecide(f2.id, "rejected"));
    user(() => store.userDecide(f3.id, "parked"));
    user(() => store.addUserItemDirect("features", "mine", "d", "later"));
    user(() => store.userDecide(s2.id, "accepted", { supersede: [s1.id] }));
    user(() => store.userRestore(v1.id));
    expect(t.takePrefix(store.get())).toBe(
      "[Plan changes since your last turn: F1 accepted, priority mvp; F2 rejected; F3 parked; " +
        "S1 superseded by S2; S2 accepted; V1 restored to proposed; F4 added by you (accepted, later)]",
    );
    expect(t.takePrefix(store.get())).toBe("");
  });

  it("a click made while Claude was mid-turn is still reported after the turn ends", () => {
    t = new UserChangeTracker(store.get());
    const c = store.addCaptured("vision", "v", "d", "q"); // Claude, mid-turn
    user(() => store.userDecide(c.id, "accepted")); // user clicks before turn_end
    t.turnEnded(store.get());
    expect(t.takePrefix(store.get())).toBe("[Plan changes since your last turn: V1 accepted]");
  });

  it("notes are reported first, once", () => {
    t = new UserChangeTracker(store.get());
    t.note("plan reopened by you after sign-off (stage review)");
    expect(t.takePrefix(store.get())).toBe("[Plan changes since your last turn: plan reopened by you after sign-off (stage review)]");
    expect(t.takePrefix(store.get())).toBe("");
  });

  it("a change undone before sending is not reported", () => {
    const p = store.addProposed("vision", "v", "d");
    t = new UserChangeTracker(store.get());
    user(() => store.userDecide(p.id, "rejected"));
    user(() => store.userRestore(p.id));
    expect(t.takePrefix(store.get())).toBe("");
  });
});
