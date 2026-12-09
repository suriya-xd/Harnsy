import * as nodeFs from "node:fs/promises";
import * as path from "node:path";
import { missingFor } from "./checklists";
import { STAGES } from "./types";
import type { Item, Plan, Review, Section, Stage, Status } from "./types";

/** Minimal filesystem surface so the store is testable without disk. readFile must reject with code "ENOENT" when missing. */
export interface FsLike {
  readFile(path: string): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  mkdir(path: string): Promise<void>;
}

export const nodeFsLike: FsLike = {
  readFile: (p) => nodeFs.readFile(p, "utf8"),
  writeFile: (p, d) => nodeFs.writeFile(p, d, "utf8"),
  rename: (a, b) => nodeFs.rename(a, b),
  mkdir: async (p) => {
    await nodeFs.mkdir(p, { recursive: true });
  },
};

export class PlanLoadError extends Error {
  constructor(message: string, readonly reason: "missing" | "corrupt", readonly backupPath?: string) {
    super(message);
    this.name = "PlanLoadError";
  }
}

const PREFIX: Record<Section, string> = {
  vision: "V", users: "U", features: "F", stack: "S", design: "D", decisions: "X",
};

export class PlanStore {
  private plan?: Plan;
  private listeners = new Set<(p: Plan) => void>();
  private queue: Promise<void> = Promise.resolve();
  private lastWrite: Promise<void> = Promise.resolve();
  private readonly file: string;

  constructor(rootDir: string, private readonly fs: FsLike = nodeFsLike) {
    this.file = path.join(rootDir, ".ideation", "plan.json");
  }

  // ---- lifecycle ----

  async load(): Promise<Plan> {
    let raw: string;
    try {
      raw = await this.fs.readFile(this.file);
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") throw new PlanLoadError(`No plan at ${this.file}`, "missing");
      throw e;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    if (!isPlan(parsed)) {
      const backup = `${this.file}.bak-${Date.now()}`;
      await this.fs.rename(this.file, backup);
      throw new PlanLoadError(`plan.json is corrupt; moved to ${backup}`, "corrupt", backup);
    }
    this.plan = parsed;
    return parsed;
  }

  async create(projectName: string): Promise<Plan> {
    try {
      await this.fs.readFile(this.file);
      throw new Error(`Plan already exists at ${this.file}`);
    } catch (e) {
      if ((e as { code?: string }).code !== "ENOENT") throw e;
    }
    this.plan = { version: 1, projectName, stage: "vision", items: [], signOffs: [] };
    this.commit();
    await this.flush();
    return this.plan;
  }

  get(): Plan {
    if (!this.plan) throw new Error("Plan not loaded");
    return this.plan;
  }

  onDidChange(listener: (p: Plan) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves once all queued writes have landed; rejects if the latest write failed. */
  flush(): Promise<void> {
    return this.lastWrite;
  }

  // ---- Claude-side mutations (can never accept/reject/park/supersede) ----

  addCaptured(section: Section, title: string, detail: string, quote: string): Item {
    return this.add({ section, title, detail, origin: "user", status: "captured", quote });
  }

  addProposed(section: Section, title: string, detail: string, priority?: "mvp" | "later"): Item {
    return this.add({ section, title, detail, origin: "claude", status: "proposed", ...(priority && { priority }) });
  }

  setReview(id: string, review: Review): void {
    this.mutable();
    const item = this.find(id);
    if (item.status !== "captured") throw new Error(`${id} is ${item.status}; only captured items can be reviewed`);
    item.review = review;
    this.commit();
  }

  updateDetail(id: string, patch: { title?: string; detail?: string; priority?: "mvp" | "later" }): void {
    this.mutable();
    const item = this.find(id);
    if (item.status !== "captured" && item.status !== "proposed") {
      throw new Error(`${id} is ${item.status}; it can no longer be edited`);
    }
    if (patch.title !== undefined) item.title = patch.title;
    if (patch.detail !== undefined) item.detail = patch.detail;
    if (patch.priority !== undefined) item.priority = patch.priority;
    this.commit();
  }

  advanceStage(): { ok: true; stage: Stage } | { ok: false; missing: string[] } {
    this.mutable();
    const plan = this.get();
    if (plan.stage === "review") return { ok: false, missing: ["Only the user's sign-off can leave the review stage"] };
    const missing = missingFor(plan.stage, plan);
    if (missing.length) return { ok: false, missing };
    plan.stage = STAGES[STAGES.indexOf(plan.stage) + 1];
    this.commit();
    return { ok: true, stage: plan.stage };
  }

  // ---- User-side mutations (UI only; never expose to Claude tools) ----

  userDecide(id: string, status: "accepted" | "rejected" | "parked", opts: { supersede?: string[] } = {}): void {
    this.mutable();
    const item = this.find(id);
    const demote = item.status === "accepted" && status !== "accepted";
    if (item.status !== "captured" && item.status !== "proposed" && !demote) {
      throw new Error(`${id} is ${item.status}; only captured or proposed items can be decided (accepted items can be rejected or parked)`);
    }
    const targets = (opts.supersede ?? []).map((t) => this.find(t));
    if (targets.length) {
      if (status !== "accepted") throw new Error("supersede is only valid when accepting an item");
      for (const t of targets) {
        if (t.id === id) throw new Error(`${id} cannot supersede itself`);
        if (t.status !== "accepted") throw new Error(`${t.id} is ${t.status}; only accepted items can be superseded`);
      }
    }
    item.status = status;
    if (status === "accepted") {
      for (const t of targets) {
        t.status = "superseded";
        t.supersededBy = id;
      }
    }
    this.commit();
  }

  addUserItemDirect(section: Section, title: string, detail: string): Item {
    return this.add({ section, title, detail, origin: "user", status: "accepted" });
  }

  signOff(): Plan {
    const plan = this.get();
    if (plan.stage === "signed_off") throw new Error("Plan is already signed off");
    if (plan.stage !== "review") throw new Error("Sign-off requires the review stage");
    const missing = missingFor("review", plan);
    if (missing.length) throw new Error(`Cannot sign off: ${missing.join("; ")}`);
    plan.signOffs.push({
      at: new Date().toISOString(),
      acceptedIds: plan.items.filter((i) => i.status === "accepted").map((i) => i.id),
    });
    plan.stage = "signed_off";
    this.commit();
    return plan;
  }

  reopen(): void {
    const plan = this.get();
    if (plan.stage !== "signed_off") throw new Error("Only a signed-off plan can be reopened");
    plan.stage = "review";
    this.commit();
  }

  // ---- internals ----

  private add(fields: Omit<Item, "id" | "createdAt">): Item {
    this.mutable();
    const plan = this.get();
    const prefix = PREFIX[fields.section];
    let max = 0;
    for (const i of plan.items) {
      if (i.id.startsWith(prefix)) max = Math.max(max, Number(i.id.slice(prefix.length)) || 0);
    }
    const item: Item = { id: `${prefix}${max + 1}`, ...fields, createdAt: new Date().toISOString() };
    plan.items.push(item);
    this.commit();
    return item;
  }

  private find(id: string): Item {
    const item = this.get().items.find((i) => i.id === id);
    if (!item) throw new Error(`Unknown item id ${id}`);
    return item;
  }

  private mutable(): void {
    if (this.get().stage === "signed_off") throw new Error("Plan is signed off; reopen it to make changes");
  }

  private commit(): void {
    const plan = this.get();
    const snapshot = JSON.stringify(plan, null, 2);
    const write = this.queue.then(async () => {
      await this.fs.mkdir(path.dirname(this.file));
      const tmp = `${this.file}.tmp`;
      await this.fs.writeFile(tmp, snapshot);
      await this.fs.rename(tmp, this.file);
    });
    this.lastWrite = write;
    this.queue = write.catch(() => {}); // a failed write must not block later ones
    write.catch(() => {}); // avoid unhandled rejection; flush() surfaces it
    for (const l of [...this.listeners]) l(plan);
  }
}

const STATUSES: Status[] = ["captured", "proposed", "accepted", "rejected", "parked", "superseded"];

function isPlan(p: unknown): p is Plan {
  const o = p as Plan | undefined;
  return (
    !!o && typeof o === "object" && o.version === 1 && typeof o.projectName === "string" &&
    STAGES.includes(o.stage) && Array.isArray(o.signOffs) && Array.isArray(o.items) &&
    o.items.every((i) => i && typeof i.id === "string" && STATUSES.includes(i.status))
  );
}
