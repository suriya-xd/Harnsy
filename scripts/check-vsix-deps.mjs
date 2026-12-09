// Packages the extension and asserts that every bare-specifier import in the
// SDK's runtime entry files (sdk.mjs and its sibling chunks) is either a node
// builtin or present (by package directory) inside the produced .vsix.
import { execSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";

const sdkDir = "node_modules/@anthropic-ai/claude-agent-sdk";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const vsix = `${pkg.name}-${pkg.version}.vsix`;

execSync("npm run package", { stdio: "inherit" });

/** Lists entry names from a zip's central directory (no external tools needed). */
function zipEntries(path) {
  const buf = readFileSync(path);
  let eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const names = [];
  for (let i = 0; i < count; i++) {
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    names.push(buf.toString("utf8", off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}
const entries = zipEntries(vsix).map((e) => e.replace(/^extension\//, ""));

const files = readdirSync(sdkDir).filter((f) => /\.(mjs|js)$/.test(f) && !statSync(join(sdkDir, f)).isDirectory());
const specs = new Set();
const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']([^"'.\/][^"']*)["']/g;
for (const f of files) {
  const src = readFileSync(join(sdkDir, f), "utf8");
  for (const m of src.matchAll(re)) specs.add(m[1]);
}

const builtins = new Set([...builtinModules, ...builtinModules.map((b) => `node:${b}`)]);
const pkgName = (s) => (s.startsWith("@") ? s.split("/").slice(0, 2).join("/") : s.split("/")[0]);
const isBuiltin = (s) => builtins.has(s) || builtins.has(s.split("/")[0]);

const missing = [];
const found = [];
for (const s of [...specs].sort()) {
  if (isBuiltin(s)) continue;
  const name = pkgName(s);
  // Skip strings that are not real specifiers (error text etc.): require a resolvable package on disk.
  try {
    statSync(join("node_modules", name));
  } catch {
    continue;
  }
  const ok = entries.some((e) => e.startsWith(`node_modules/${name}/package.json`));
  (ok ? found : missing).push(name);
}
// Transitive: every declared (non-optional) dependency of the shipped packages must be present too.
const seen = new Set();
const walk = (name) => {
  if (seen.has(name)) return;
  seen.add(name);
  let meta;
  try {
    meta = JSON.parse(readFileSync(join("node_modules", name, "package.json"), "utf8"));
  } catch {
    return; // nested/unresolvable at top level; covered by vsce's own dependency listing
  }
  for (const dep of Object.keys(meta.dependencies ?? {})) {
    if (!entries.some((e) => e.startsWith(`node_modules/${dep}/package.json`))) {
      try {
        statSync(join("node_modules", dep));
        missing.push(dep);
      } catch {
        /* nested install, skip */
      }
    }
    walk(dep);
  }
};
for (const n of found) walk(n);
console.log("bare packages shipped:", [...new Set(found)].join(", "));
if (missing.length) {
  console.error("MISSING from .vsix:", [...new Set(missing)].join(", "));
  process.exit(1);
}
console.log("OK: all runtime bare imports of the SDK are builtins or in the .vsix");
