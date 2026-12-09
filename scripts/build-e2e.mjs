import * as esbuild from "esbuild";

await esbuild.build({
  entryPoints: ["test/e2e/runTest.ts", "test/e2e/suite/index.ts", "test/e2e/suite/smoke.test.ts"],
  bundle: true,
  outdir: "out/e2e",
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode", "mocha", "@vscode/test-electron"],
});
