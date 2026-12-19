/**
 * Loads lib/services/assets/*.ts into a plain Node process — the
 * tests/services/load-screenshots.js idiom. DB-free: the assets module's only
 * runtime dependency outside node is `aws4fetch`, which resolves from the repo's
 * node_modules as-is.
 */

const fs = require("fs");
const path = require("path");
const ts = require("typescript");
const { loadSchema, BUILD_DIR: SCHEMA_BUILD_DIR } = require("../schema/load-schema");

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
  loadSchema();
  const schemaIndex = path.join(SCHEMA_BUILD_DIR, "index.js");
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.writeFileSync(path.join(BUILD_DIR, "package.json"), JSON.stringify({ type: "commonjs" }));
  fs.writeFileSync(path.join(BUILD_DIR, "server-only-stub.js"), "module.exports = {};\n");
  const assets = transpileTo("lib/services/assets/assets.ts", "assets.js", [
    ["server-only", "./server-only-stub.js"],
    ["@arkaik/schema", schemaIndex],
  ]);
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

/**
 * Loads both asset route handlers with the outside world stubbed: the caller
 * (`@/lib/services/auth`), the database switch (`@/lib/services/db`) and
 * `projectAccess` (`@/lib/services/graph/store`) are controllable stubs; the
 * real access helpers and write guard run. The bucket is replaced by
 * reassigning `bucketModule.getAssetBucket` (CommonJS exports are mutable and
 * the transpiled routes call through the module object).
 */
function loadAssetRoutes() {
  const files = prepare();
  const write = (name, text) => fs.writeFileSync(path.join(BUILD_DIR, name), text);
  write(
    "auth-stub.js",
    "const state = { caller: null };\n" +
      "module.exports = {\n" +
      "  __state: state,\n" +
      "  getCaller: async () => state.caller,\n" +
      "  hasScope: (caller, scope) => caller.scopes.includes(scope),\n" +
      "};\n",
  );
  write(
    "db-stub.js",
    "const state = { configured: true };\n" +
      "module.exports = {\n" +
      "  __state: state,\n" +
      "  servicesConfigured: () => state.configured,\n" +
      "  servicesUnavailable: (s) => Response.json({ error: 'services_unavailable', message: s }, { status: 503 }),\n" +
      "};\n",
  );
  write(
    "store-stub.js",
    "const state = { access: {} };\n" +
      "module.exports = {\n" +
      "  __state: state,\n" +
      "  projectAccess: async (projectId) => state.access[projectId] ?? null,\n" +
      "};\n",
  );
  const COMMON = [
    ["server-only", "./server-only-stub.js"],
    ["@/lib/services/auth", "./auth-stub.js"],
    ["@/lib/services/db", "./db-stub.js"],
    ["@/lib/services/graph/store", "./store-stub.js"],
    ["@/lib/services/graph/access", "./access.js"],
    ["@/lib/services/graph/write-guard", "./write-guard.js"],
    ["@/lib/services/assets/assets", "./assets.js"],
    ["@/lib/services/assets/bucket", "./bucket.js"],
  ];
  transpileTo("lib/services/graph/access.ts", "access.js", COMMON);
  transpileTo("lib/services/graph/write-guard.ts", "write-guard.js", COMMON);
  const upload = transpileTo("app/api/graph/projects/[projectId]/assets/route.ts", "route-upload.js", COMMON);
  const read = transpileTo("app/api/graph/projects/[projectId]/assets/[assetId]/route.ts", "route-read.js", COMMON);
  return {
    upload: require(upload),
    read: require(read),
    assets: require(files.assets),
    bucketModule: require(files.bucket),
    auth: require(path.join(BUILD_DIR, "auth-stub.js")).__state,
    db: require(path.join(BUILD_DIR, "db-stub.js")).__state,
    store: require(path.join(BUILD_DIR, "store-stub.js")).__state,
  };
}

module.exports.loadAssetRoutes = loadAssetRoutes;
