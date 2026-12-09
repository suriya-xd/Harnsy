// Packaging sanity check: dist/extension.js must keep a real dynamic import of
// the ESM-only SDK, and the SDK must be importable from node_modules.
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../dist/extension.js", import.meta.url), "utf8");
if (!/import\(\s*["']@anthropic-ai\/claude-agent-sdk["']\s*\)/.test(src)) {
  console.error("FAIL: dist/extension.js has no dynamic import of the SDK");
  process.exit(1);
}
if (/require\(\s*["']@anthropic-ai\/claude-agent-sdk["']\s*\)/.test(src)) {
  console.error("FAIL: SDK is loaded via require()");
  process.exit(1);
}
const m = await import("@anthropic-ai/claude-agent-sdk");
console.log("dynamic import kept; typeof query =", typeof m.query);
if (typeof m.query !== "function") process.exit(1);
