import type { Plan } from "../plan/types";

/** CLAUDE.md for the build phase: where the plan lives and the scope rules. */
export function renderClaudeMd(plan: Plan): string {
  return `# ${plan.projectName}

This project was planned in advance. The plan is frozen; follow it.

## Where things are

- \`BUILD.md\`: the milestones to build, in order.
- \`docs/plan/PROJECT.md\`: vision and users.
- \`docs/plan/FEATURES.md\`: features, with MVP and Later items.
- \`docs/plan/TECH_STACK.md\`: the chosen stack.
- \`docs/plan/DESIGN.md\`: design decisions.
- \`docs/plan/DECISIONS.md\`: other decisions.

## Rules

- Build only the accepted MVP items listed in \`docs/plan/\` and \`BUILD.md\`.
- Treat everything under "Later" and "Out of scope" as forbidden unless the user explicitly asks for it.
- Ask the user before adding any scope that is not in the plan.
- Work one milestone at a time, and check its "Done when" before starting the next.
- If a "Plan changes" section appears below, it lists what changed since the previous sign-off; honor it.
`;
}
