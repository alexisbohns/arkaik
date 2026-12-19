/**
 * Loads lib/services/assets/*.ts into a plain Node process — the
 * tests/services/load-screenshots.js idiom. DB-free: the assets module's only
 * runtime dependency outside node is `aws4fetch`, which resolves from the repo's
 * node_modules as-is.
 */

const fs = require("fs");
const path = require("path");
const ts = require("typescript");

const ROOT = path.join(__dirname, "..", "..");
const BUILD_DIR = path.join(__dirname, ".test-build-assets");
const COMPILER_OPTIONS = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true };

function transpileTo(srcRel, outName, rewrites = []) {
  const source = fs.readFileSync(path.join(ROOT, srcRel), "utf8");
  let { outputText } = ts.transpileModule(source, { fileName: path.basename(srcRel), compilerOptions: COMPILER_OPTIONS });
  for (const [specifier, replacement] of rewrites) {
    const escaped = specifier.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    outputText = outputText.replace(new RegExp(`require\\((['"])${escaped}\\1\\)`, "g"), `require(${JSON.stringify(replacement)})`);
  }
  const outFile = path.join(BUILD_DIR, outName);
  fs.writeFileSync(outFile, outputText);
  delete require.cache[outFile];
  return outFile;
}

function prepare() {
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.writeFileSync(path.join(BUILD_DIR, "package.json"), JSON.stringify({ type: "commonjs" }));
  fs.writeFileSync(path.join(BUILD_DIR, "server-only-stub.js"), "module.exports = {};\n");
  const assets = transpileTo("lib/services/assets/assets.ts", "assets.js", [["server-only", "./server-only-stub.js"]]);
  const bucket = transpileTo("lib/services/assets/bucket.ts", "bucket.js", [
    ["server-only", "./server-only-stub.js"],
    ["@/lib/services/assets/assets", "./assets.js"],
  ]);
  return { assets, bucket };
}

function loadAssets() {
  const files = prepare();
  return { ...require(files.assets), ...require(files.bucket), bucketModule: require(files.bucket) };
}

module.exports = { loadAssets, prepare, transpileTo, BUILD_DIR };
