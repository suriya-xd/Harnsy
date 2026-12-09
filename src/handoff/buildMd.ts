import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { Plan } from "../plan/types";

export interface BuildSdk {
  query: (params: { prompt: string; options?: Options }) => AsyncIterable<any>;
}

const SYSTEM =
  "You turn a frozen project plan into a build order for a coding agent. Output only markdown. " +
  "Produce numbered milestones, each headed `## Milestone N: <name>`, listing the feature ids it covers " +
  "and ending with a line `Done when: <a concrete, checkable condition>`. Put project setup from the stack " +
  "in the first milestone. Cover every accepted MVP feature exactly once. Do not add features.";

function planPrompt(plan: Plan): string {
  const accepted = plan.items.filter((i) => i.status === "accepted");
  const features = accepted.filter((i) => i.section === "features" && i.priority === "mvp");
  const stack = accepted.filter((i) => i.section === "stack");
  const fmt = (i: { id: string; title: string; detail: string }) => `- ${i.id} ${i.title}: ${i.detail.trim()}`;
  return [
    `Project: ${plan.projectName}`,
    "",
    "Accepted MVP features:",
    ...(features.length ? features.map(fmt) : ["- (none)"]),
    "",
    "Accepted stack:",
    ...(stack.length ? stack.map(fmt) : ["- (none)"]),
  ].join("\n");
}

/** One tool-less SDK query that turns the accepted MVP features and stack into BUILD.md milestones. */
export async function generateBuildMd(plan: Plan, sdk: BuildSdk, apiKey: string): Promise<string> {
  const stream = sdk.query({
    prompt: planPrompt(plan),
    options: {
      model: "claude-opus-5-5",
      systemPrompt: SYSTEM,
      tools: [],
      settingSources: [],
      env: { ...process.env, ANTHROPIC_API_KEY: apiKey },
    },
  });
  for await (const msg of stream) {
    if (msg.type !== "result") continue;
    if (msg.subtype === "success") return String(msg.result).trim() + "\n";
    throw new Error(`BUILD.md generation failed: ${(msg.errors ?? []).join("; ") || msg.subtype}`);
  }
  throw new Error("BUILD.md generation ended without a result");
}
