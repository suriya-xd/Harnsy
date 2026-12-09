import type { FsLike } from "../../src/plan/PlanStore";

/** In-memory FsLike for tests. Paths are normalised to forward slashes. */
export class MemFs implements FsLike {
  files = new Map<string, string>();
  protected n = (p: string) => p.replace(/\\/g, "/");
  async readFile(p: string): Promise<string> {
    const v = this.files.get(this.n(p));
    if (v === undefined) throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
    return v;
  }
  async writeFile(p: string, data: string): Promise<void> {
    this.files.set(this.n(p), data);
  }
  async rename(from: string, to: string): Promise<void> {
    const v = await this.readFile(from);
    this.files.delete(this.n(from));
    this.files.set(this.n(to), v);
  }
  async mkdir(_p: string): Promise<void> {}
  paths(): string[] {
    return [...this.files.keys()];
  }
}

/** MemFs with controllable write latency and failures, for persistence-ordering tests. */
export class SlowFs extends MemFs {
  /** Delay in ms for the Nth writeFile call (0-based); defaults to 0. */
  delays: number[] = [];
  /** Zero-based writeFile call indexes that should reject. */
  failOn = new Set<number>();
  /** Item counts of each snapshot, in the order the final rename landed. */
  landed: number[] = [];
  private calls = 0;
  async writeFile(p: string, data: string): Promise<void> {
    const n = this.calls++;
    await new Promise((r) => setTimeout(r, this.delays[n] ?? 0));
    if (this.failOn.has(n)) throw new Error(`injected write failure #${n}`);
    await super.writeFile(p, data);
  }
  /** Error codes the next rename calls reject with, in order (e.g. "EPERM"). */
  renameFailures: string[] = [];
  /** Total rename calls, including failed ones. */
  renameAttempts = 0;
  async rename(from: string, to: string): Promise<void> {
    this.renameAttempts++;
    const code = this.renameFailures.shift();
    if (code) throw Object.assign(new Error(`${code}: injected rename failure`), { code });
    await super.rename(from, to);
    if (!to.includes(".bak-")) this.landed.push(JSON.parse(this.files.get(this.n(to))!).items.length);
  }
}
