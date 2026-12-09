import * as path from "node:path";
import { nodeFsLike } from "./PlanStore";
import type { FsLike } from "./PlanStore";
import { renderDocs } from "./render";
import type { DocName } from "./render";
import type { Plan } from "./types";

/** Writes the rendered plan docs into `<rootDir>/docs/plan/`. */
export async function writeDocs(rootDir: string, plan: Plan, fs: FsLike = nodeFsLike): Promise<void> {
  const dir = path.join(rootDir, "docs", "plan");
  await fs.mkdir(dir);
  const docs = renderDocs(plan);
  for (const name of Object.keys(docs) as DocName[]) {
    await fs.writeFile(path.join(dir, name), docs[name]);
  }
}
