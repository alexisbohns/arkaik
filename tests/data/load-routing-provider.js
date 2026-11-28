/**
 * Loads lib/data/routing-provider.ts, with the real remote-provider.ts and
 * seed-project-id.ts it imports at runtime, into Node without a bundler — the
 * same transpile-on-the-fly approach as the other tests/data loaders. All three
 * have type-only or relative imports, except `sonner` (remote-provider toasts a
 * reader's read-only refusal), which is a recording stub.
 */

const fs = require("fs");
const path = require("path");
const ts = require("typescript");
const { writeSonnerStub } = require("./sonner-stub");

const ROOT = path.join(__dirname, "..", "..");
const BUILD_DIR = path.join(__dirname, ".test-build-routing-provider");

const COMPILER_OPTIONS = {
  module: ts.ModuleKind.CommonJS,
  target: ts.ScriptTarget.ES2020,
  esModuleInterop: true,
};

function loadRoutingProvider() {
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.writeFileSync(path.join(BUILD_DIR, "package.json"), JSON.stringify({ type: "commonjs" }));

  // remote-provider.ts toasts a reader's read-only refusal.
  writeSonnerStub(BUILD_DIR);

  for (const name of ["routing-provider", "remote-provider", "seed-project-id"]) {
    const src = path.join(ROOT, "lib", "data", `${name}.ts`);
    const out = ts.transpileModule(fs.readFileSync(src, "utf8"), { fileName: `${name}.ts`, compilerOptions: COMPILER_OPTIONS }).outputText;
    const outFile = path.join(BUILD_DIR, `${name}.js`);
    fs.writeFileSync(outFile, out);
    delete require.cache[outFile];
  }

  return {
    routing: require(path.join(BUILD_DIR, "routing-provider.js")),
    remote: require(path.join(BUILD_DIR, "remote-provider.js")),
  };
}

module.exports = { loadRoutingProvider, BUILD_DIR };
