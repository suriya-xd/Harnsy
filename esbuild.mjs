import * as esbuild from "esbuild";

const watch = process.argv.includes("--watch");

const options = {
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "dist/extension.js",
  platform: "node",
  format: "cjs",
  target: "node20",
  sourcemap: true,
  // zod stays external so the SDK and our tools share one runtime instance.
  // The SDK is ESM and spawns a native binary from its sibling package, so it
  // must stay unbundled and be shipped in the .vsix node_modules.
  external: ["vscode", "@anthropic-ai/claude-agent-sdk", "zod"],
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
