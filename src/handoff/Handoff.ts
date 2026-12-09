import * as path from "node:path";
import { nodeFsLike, type FsLike, type PlanStore } from "../plan/PlanStore";
import type { Plan } from "../plan/types";
import { writeDocs } from "../plan/writeDocs";
import { withChangeNotes } from "./changes";
import { renderClaudeMd } from "./claudeMd";

export const START_PROMPT = "Read CLAUDE.md and BUILD.md, then start milestone 1";
export const UPDATE_PROMPT = "Read the latest Plan changes in CLAUDE.md and BUILD.md and apply them";

export interface HandoffUi {
  confirmSignOff(): Promise<boolean>;
  reviewBuildMd(path: string): Promise<"approve" | "regenerate" | "edit" | undefined>;
  /** Status-bar "Approve BUILD.md" item: true when clicked, false if cancelled. */
  waitForApproval(): Promise<boolean>;
  /** Opens a terminal running `claude "<prompt>"`. */
  launchClaude(root: string, prompt: string): void;
  /** After a re-sign-off: tell the user to update the running build, offering a new terminal. */
  planUpdated(root: string): void;
  info(msg: string): void;
  error(msg: string): void;
}

export interface HandoffDeps {
  root: string;
  store: PlanStore;
  fs?: FsLike;
  generateBuildMd: (plan: Plan) => Promise<string>;
  ui: HandoffUi;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Freezes the plan, writes CLAUDE.md and BUILD.md, gets BUILD.md approved, then launches Claude Code. */
export async function runHandoff(deps: HandoffDeps): Promise<void> {
  const { root, store, ui } = deps;
  const fs = deps.fs ?? nodeFsLike;
  if (!(await ui.confirmSignOff())) return;

  let plan: Plan;
  try {
    plan = store.signOff();
    await store.flush();
    await writeDocs(root, plan, fs);
    await fs.writeFile(path.join(root, "CLAUDE.md"), withChangeNotes(renderClaudeMd(plan), plan));
  } catch (e) {
    ui.error(`Sign-off failed: ${errText(e)}`);
    return;
  }

  const buildPath = path.join(root, "BUILD.md");
  try {
    for (;;) {
      await fs.writeFile(buildPath, withChangeNotes(await deps.generateBuildMd(plan), plan));
      let choice = await ui.reviewBuildMd(buildPath);
      if (choice === "regenerate") continue;
      if (choice !== "approve") choice = (await ui.waitForApproval()) ? "approve" : undefined;
      if (choice === "approve") {
        startBuild(ui, root, plan);
      } else {
        ui.info(
          'Plan stays signed off and BUILD.md is on disk. Run "Ideation: Approve BUILD.md" when you are ready, or reopen the plan.',
        );
      }
      return;
    }
  } catch (e) {
    ui.error(`Could not prepare BUILD.md: ${errText(e)}`);
  }
}

/** First sign-off starts the build; a re-sign-off must not start a second, conflicting one. */
export function startBuild(ui: HandoffUi, root: string, plan: Plan): void {
  if (plan.signOffs.length > 1) ui.planUpdated(root);
  else ui.launchClaude(root, START_PROMPT);
}

/** "Approve BUILD.md" with no wait pending (toast closed, or after a restart): start the build if it is ready. */
export async function approveExisting(deps: { root: string; store: PlanStore; fs?: FsLike; ui: HandoffUi }): Promise<void> {
  const { root, store, ui } = deps;
  const fs = deps.fs ?? nodeFsLike;
  const plan = store.get();
  if (plan.stage !== "signed_off") {
    ui.info("Nothing to approve: sign off the plan first.");
    return;
  }
  try {
    await fs.readFile(path.join(root, "BUILD.md"));
  } catch {
    ui.info("BUILD.md was not found. Reopen the plan and sign off again to generate it.");
    return;
  }
  startBuild(ui, root, plan);
}
