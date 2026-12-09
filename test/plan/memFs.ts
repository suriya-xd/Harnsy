import type { FsLike } from "../../src/plan/PlanStore";

/** In-memory FsLike for tests. Paths are normalised to forward slashes. */
export class MemFs implements FsLike {
  files = new Map<string, string>();
  private n = (p: string) => p.replace(/\\/g, "/");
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
