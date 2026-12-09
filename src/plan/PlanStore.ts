import * as nodeFs from "node:fs/promises";
import * as path from "node:path";
import { missingFor } from "./checklists";
import { STAGES } from "./types";
import type { Item, Plan, Priority, Review, Section, Stage, Status } from "./types";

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
  private writeErrorListeners = new Set<(e: Error) => void>();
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
    const problem = parsed === undefined ? "not valid JSON" : planProblem(parsed);
    if (problem) {
      const backup = `${this.file}.bak-${Date.now()}`;
      await this.fs.rename(this.file, backup);
      throw new PlanLoadError(`plan.json is invalid (${problem}); moved to ${backup}`, "corrupt", backup);
    }
    this.plan = parsed as Plan;
    return this.plan;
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

  /** Called with the error when a plan.json write finally fails (after retries). */
  onWriteError(listener: (e: Error) => void): () => void {
    this.writeErrorListeners.add(listener);
    return () => this.writeErrorListeners.delete(listener);
  }

  /** Resolves once all queued writes have landed; rejects if the latest write failed. */
  flush(): Promise<void> {
    return this.lastWrite;
  }

  // ---- Claude-side mutations (can never accept/reject/park/supersede) ----

  addCaptured(section: Section, title: string, detail: string, quote: string, priority?: Priority): Item {
    return this.add({ section, title, detail, origin: "user", status: "captured", quote, ...(priority && { priority }) });
  }

  addProposed(section: Section, title: string, detail: string, priority?: Priority): Item {
    return this.add({ section, title, detail, origin: "claude", status: "proposed", ...(priority && { priority }) });
  }

  setReview(id: string, review: Review): void {
    this.mutable();
    const item = this.find(id);
    if (item.status !== "captured") throw new Error(`${id} is ${item.status}; only captured items can be reviewed`);
    item.review = review;
    this.commit();
  }

  updateDetail(id: string, patch: { title?: string; detail?: string; priority?: Priority }): void {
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

  /**
   * The user's decision on an item. Allowed transitions:
   * captured/proposed -> accepted/rejected/parked; accepted -> rejected/parked;
   * parked -> accepted/rejected. Demoting an accepted item restores the items it superseded.
   */
  userDecide(id: string, status: "accepted" | "rejected" | "parked", opts: { supersede?: string[] } = {}): void {
    this.mutable();
    const item = this.find(id);
    const from = item.status;
    const allowed =
      from === "captured" || from === "proposed" ||
      (from === "accepted" && status !== "accepted") ||
      (from === "parked" && status !== "parked");
    if (!allowed) {
      throw new Error(
        `${id} is ${from}; it cannot become ${status} (open items can be decided, accepted items rejected or parked, parked items accepted or rejected)`,
      );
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
    } else if (from === "accepted") {
      // Undo what this item superseded, so rejecting one item never loses another.
      for (const t of this.get().items) {
        if (t.status === "superseded" && t.supersededBy === id) {
          t.status = "accepted";
          delete t.supersededBy;
        }
      }
    }
    this.commit();
  }

  /** The user restores a rejected item to proposed so it can be decided again. */
  userRestore(id: string): void {
    this.mutable();
    const item = this.find(id);
    if (item.status !== "rejected") throw new Error(`${id} is ${item.status}; only rejected items can be restored`);
    item.status = "proposed";
    this.commit();
  }

  /** The user sets an item's priority; allowed on captured, proposed and accepted items. */
  userSetPriority(id: string, priority: Priority): void {
    this.mutable();
    if (!PRIORITIES.includes(priority)) throw new Error(`Unknown priority ${String(priority)}`);
    const item = this.find(id);
    if (item.status !== "captured" && item.status !== "proposed" && item.status !== "accepted") {
      throw new Error(`${id} is ${item.status}; its priority cannot be changed`);
    }
    item.priority = priority;
    this.commit();
  }

  addUserItemDirect(section: Section, title: string, detail: string, priority?: Priority): Item {
    return this.add({ section, title, detail, origin: "user", status: "accepted", ...(priority && { priority }) });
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

  /** OneDrive and virus scanners briefly lock files on Windows; retry those renames a few times. */
  private async renameWithRetry(from: string, to: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.fs.rename(from, to);
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (attempt >= RENAME_RETRIES || !code || !RETRYABLE.includes(code)) throw e;
        await new Promise((r) => setTimeout(r, 25 * 2 ** attempt));
      }
    }
  }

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
      await this.renameWithRetry(tmp, this.file);
    });
    this.lastWrite = write;
    this.queue = write.catch(() => {}); // a failed write must not block later ones
    write.catch((e) => {
      // flush() also surfaces it; listeners tell the user.
      const err = e instanceof Error ? e : new Error(String(e));
      for (const l of [...this.writeErrorListeners]) l(err);
    });
    for (const l of [...this.listeners]) l(plan);
  }
}

const RENAME_RETRIES = 3;
const RETRYABLE = ["EPERM", "EBUSY", "EACCES"];
const STATUSES: Status[] = ["captured", "proposed", "accepted", "rejected", "parked", "superseded"];
const SECTIONS: Section[] = ["vision", "users", "features", "stack", "design", "decisions"];
const ORIGINS = ["user", "claude"];
const PRIORITIES: Priority[] = ["mvp", "later"];
const VERDICTS = ["solid", "concerns"];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStrArray = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
const optStr = (v: unknown) => v === undefined || typeof v === "string";

/** Why the value is not a usable Plan, or undefined when it is. */
function planProblem(p: unknown): string | undefined {
  if (!isObj(p)) return "not an object";
  if (p.version !== 1) return "version must be 1";
  if (typeof p.projectName !== "string") return "projectName must be a string";
  if (!STAGES.includes(p.stage as Stage)) return `stage ${JSON.stringify(p.stage)} is not one of ${STAGES.join(", ")}`;
  if (!Array.isArray(p.signOffs)) return "signOffs must be an array";
  for (const s of p.signOffs) {
    if (!isObj(s) || typeof s.at !== "string" || !isStrArray(s.acceptedIds)) {
      return "signOffs entries need a string at and a string array acceptedIds";
    }
  }
  if (!Array.isArray(p.items)) return "items must be an array";
  const seen = new Set<string>();
  for (const [n, i] of p.items.entries()) {
    const where = `item ${n}${isObj(i) && typeof i.id === "string" ? ` (${i.id})` : ""}`;
    const problem = itemProblem(i);
    if (problem) return `${where}: ${problem}`;
    const id = (i as Item).id;
    if (seen.has(id)) return `duplicate item id ${id}`;
    seen.add(id);
  }
  return undefined;
}

function itemProblem(i: unknown): string | undefined {
  if (!isObj(i)) return "item is not an object";
  if (typeof i.id !== "string" || !i.id) return "id must be a non-empty string";
  if (!SECTIONS.includes(i.section as Section)) return `section ${JSON.stringify(i.section)} is not one of ${SECTIONS.join(", ")}`;
  if (typeof i.title !== "string") return "title must be a string";
  if (typeof i.detail !== "string") return "detail must be a string";
  if (!ORIGINS.includes(i.origin as string)) return `origin ${JSON.stringify(i.origin)} must be user or claude`;
  if (!STATUSES.includes(i.status as Status)) return `status ${JSON.stringify(i.status)} is not one of ${STATUSES.join(", ")}`;
  if (i.priority !== undefined && !PRIORITIES.includes(i.priority as Priority)) return `priority ${JSON.stringify(i.priority)} must be mvp or later`;
  if (!optStr(i.quote)) return "quote must be a string";
  if (!optStr(i.supersededBy)) return "supersededBy must be a string";
  if (i.review !== undefined) {
    const r = i.review;
    if (!isObj(r) || !VERDICTS.includes(r.verdict as string) || !isStrArray(r.concerns) || !isStrArray(r.conflictsWith)) {
      return "review needs verdict solid|concerns and string arrays concerns and conflictsWith";
    }
  }
  return undefined;
}
