#!/usr/bin/env node

/**
 * The Publik preview's asset classification (lib/utils/publik-preview.ts).
 * A screenshot stored in arkaik's private bucket is an authenticated URL, so
 * an anonymous reader of /p/… must get the placeholder, never a broken image
 * (docs/superpowers/specs/2026-12-19-hosted-screenshot-storage-design.md).
 */

const fs = require("fs");
const path = require("path");
const ts = require("typescript");

const ROOT = path.join(__dirname, "..", "..");
const BUILD_DIR = path.join(__dirname, ".test-build-publik-preview");
fs.rmSync(BUILD_DIR, { recursive: true, force: true });
fs.mkdirSync(BUILD_DIR, { recursive: true });
fs.writeFileSync(path.join(BUILD_DIR, "package.json"), JSON.stringify({ type: "commonjs" }));
const { outputText } = ts.transpileModule(fs.readFileSync(path.join(ROOT, "lib", "utils", "publik-preview.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
});
fs.writeFileSync(path.join(BUILD_DIR, "publik-preview.js"), outputText);
const { summarizeBundle } = require(path.join(BUILD_DIR, "publik-preview.js"));

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`PASS: ${name}`);
  else { failures++; console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`); }
}

const bundleWith = (shot) => ({
  project: { title: "P" },
  nodes: [{ id: "V-a", species: "view", metadata: { platformScreenshots: { web: shot } } }],
  edges: [],
});
const HASH = "a".repeat(64);

check(
  "a public https screenshot is an image",
  JSON.stringify(summarizeBundle(bundleWith("https://shots.example/a.png")).previewAsset) === JSON.stringify({ kind: "image", src: "https://shots.example/a.png" }),
);
check(
  "an arkaik private asset url is a placeholder",
  summarizeBundle(bundleWith(`https://arkaik.app/api/graph/projects/prj_x/assets/${HASH}.png`)).previewAsset.kind === "placeholder",
);
check(
  "on any origin (exported bundles carry the uploader's host)",
  summarizeBundle(bundleWith(`https://preview-123.vercel.app/api/graph/projects/prj_x/assets/${HASH}.webp`)).previewAsset.kind === "placeholder",
);
check(
  "a lookalike path that is not an asset id stays an image",
  summarizeBundle(bundleWith("https://cdn.example/api/graph/projects/x/assets/logo.png")).previewAsset.kind === "image",
);
check("a relative path stays a placeholder", summarizeBundle(bundleWith("assets/web/a.png")).previewAsset.kind === "placeholder");

console.log(failures === 0 ? "\nAll publik preview tests passed." : `\n${failures} publik preview test(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
