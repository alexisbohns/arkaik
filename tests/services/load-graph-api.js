/**
 * Loads the hosted graph store, the real `getCaller()` seam, and every
 * /api/graph route handler into a running Node process without a bundler — the
 * same transpile-on-the-fly approach as load-synk-api.js / load-token-api.js.
 *
 * Only `@/auth` (NextAuth, ESM-only) is stubbed. The store, the token
 * verification, the owner resolution, the scope checks, and the Postgres
 * transactions all run for real — stubbing any of those would leave the parts
 * most likely to be wrong untested.
 */

const fs = require("fs");
const path = require("path");
const ts = require("typescript");
const { loadSchema, BUILD_DIR: SCHEMA_BUILD_DIR } = require("../schema/load-schema");

const ROOT = path.join(__dirname, "..", "..");
const BUILD_DIR = path.join(__dirname, ".test-build-graph");

const COMPILER_OPTIONS = {
  module: ts.ModuleKind.CommonJS,
  target: ts.ScriptTarget.ES2020,
  esModuleInterop: true,
};

function transpile(srcAbsPath, fileName, rewrites) {
  const source = fs.readFileSync(srcAbsPath, "utf8");
  let { outputText } = ts.transpileModule(source, { fileName, compilerOptions: COMPILER_OPTIONS });
  for (const [specifier, replacement] of rewrites) {
    const pattern = new RegExp(
      `require\\((['"])${specifier.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\1\\)`,
      "g",
    );
    outputText = outputText.replace(pattern, `require(${JSON.stringify(replacement)})`);
  }
  return outputText;
}

function loadGraphApi() {
  loadSchema();
  const schemaIndex = path.join(SCHEMA_BUILD_DIR, "index.js");

  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.writeFileSync(path.join(BUILD_DIR, "package.json"), JSON.stringify({ type: "commonjs" }));

  const write = (name, text) => fs.writeFileSync(path.join(BUILD_DIR, name), text);
  const serverOnlyStub = "./server-only-stub.js";
  write("server-only-stub.js", "module.exports = {};\n");

  write(
    "auth-module-stub.js",
    "let current = null;\n" +
      "module.exports = {\n" +
      "  auth: async () => current,\n" +
      "  __setSession: (s) => { current = s; },\n" +
      "};\n",
  );

  const COMMON = [
    ["server-only", serverOnlyStub],
    ["@arkaik/schema", schemaIndex],
    ["@/lib/services/db", "./db.js"],
    ["@/lib/services/limits", "./limits.js"],
    ["@/lib/services/owners", "./owners.js"],
    ["@/lib/services/tokens", "./tokens.js"],
    ["@/lib/services/auth", "./auth.js"],
    ["@/lib/services/graph/etag", "./etag.js"],
    ["@/lib/services/graph/quality-events", "./quality-events.js"],
    ["@/lib/services/graph/live", "./live.js"],
    ["@/lib/services/graph/screenshots", "./screenshots.js"],
    ["@/lib/services/graph/restore", "./restore.js"],
    ["@/lib/services/graph/access", "./access.js"],
    ["@/lib/services/graph/store", "./store.js"],
    ["@/lib/services/graph/shares", "./shares.js"],
    ["@/lib/services/graph/write-guard", "./write-guard.js"],
    ["@/lib/services/graph/repos", "./repos.js"],
    ["@/lib/services/github/paths", "./github-paths.js"],
    ["@/lib/services/github/users", "./github-users.js"],
    ["@/lib/services/graph/read-route", "./read-route.js"],
    ["@/lib/services/graph/journal-page-query", "./journal-page-query.js"],
    ["@/lib/pollen/map", "./pollen-map.js"],
    ["@/lib/utils/quality", "./quality.js"],
    ["@/auth", "./auth-module-stub.js"],
  ];

  const src = (...parts) => path.join(ROOT, ...parts);

  // The REAL module: `foldQualityEvents`, which the project GET route calls
  // to fold quality.finding.resolved events over a bundle's stored findings on
  // read (issue #382 phase E). Pure, and its only runtime import is
  // @arkaik/schema, so COMMON covers it.
  write("quality.js", transpile(src("lib", "utils", "quality.ts"), "quality.ts", COMMON));
  write("db.js", transpile(src("lib", "services", "db.ts"), "db.ts", COMMON));
  write("limits.js", transpile(src("lib", "services", "limits.ts"), "limits.ts", COMMON));
  write("owners.js", transpile(src("lib", "services", "owners.ts"), "owners.ts", COMMON));
  write("tokens.js", transpile(src("lib", "services", "tokens.ts"), "tokens.ts", COMMON));
  write("auth.js", transpile(src("lib", "services", "auth.ts"), "auth.ts", COMMON));
  // store.ts now imports from restore.ts (checkHostedEntityLimit,
  // classifyIfMatch, computeBundleDelta for replaceProjectBundle — Task 11).
  // The REAL module, transpiled, not a stub: restore.ts is pure and cheap
  // (import "server-only" and a table lookup in limits.ts, both already
  // loaded for real here), so stubbing it would only hide bugs, mirroring
  // how limits.ts/owners.ts are already treated in this same COMMON table.
  // The read validators' format and the weak If-None-Match comparison. Pure,
  // no `server-only`, no database — and required by store.ts, read-route.ts
  // and the project GET route, so it is written before any of them.
  write("etag.js", transpile(src("lib", "services", "graph", "etag.ts"), "etag.ts", COMMON));
  // The quality/events POST route's planner — pure, over @arkaik/schema and
  // the real `foldQualityEvents` above.
  write(
    "quality-events.js",
    transpile(src("lib", "services", "graph", "quality-events.ts"), "quality-events.ts", COMMON),
  );
  // The live door's planner (issue #424) — pure, over @arkaik/schema.
  write("live.js", transpile(src("lib", "services", "graph", "live.ts"), "live.ts", COMMON));
  write("screenshots.js", transpile(src("lib", "services", "graph", "screenshots.ts"), "screenshots.ts", COMMON));
  write("restore.js", transpile(src("lib", "services", "graph", "restore.ts"), "restore.ts", COMMON));
  // The read-access value (ReadAccess / readAccessOf / ownerOnly): store.ts's read
  // functions take it, and read-route.ts and the routes build it. Pure.
  write("access.js", transpile(src("lib", "services", "graph", "access.ts"), "access.ts", COMMON));
  write("store.js", transpile(src("lib", "services", "graph", "store.ts"), "store.ts", COMMON));
  // Project sharing (db/migrations/014_project_shares.sql): the share store.
  // Imports only db + limits, both real above.
  write("shares.js", transpile(src("lib", "services", "graph", "shares.ts"), "shares.ts", COMMON));
  // The write routes' read-only gate (project sharing): reads store.ts's
  // projectAccess, so it loads after it.
  write("write-guard.js", transpile(src("lib", "services", "graph", "write-guard.ts"), "write-guard.ts", COMMON));
  // The repo-links store and the pure path rule it imports — reached by the
  // repos route, which carries the read-only guard like every write route.
  write("repos.js", transpile(src("lib", "services", "graph", "repos.ts"), "repos.ts", COMMON));
  write("github-paths.js", transpile(src("lib", "services", "github", "paths.ts"), "paths.ts", COMMON));
  // The GitHub username lookup the share-management route resolves invitees
  // with: pure but for one injectable fetch, so the tests stub globalThis.fetch.
  write("github-users.js", transpile(src("lib", "services", "github", "users.ts"), "users.ts", COMMON));
  write("read-route.js", transpile(src("lib", "services", "graph", "read-route.ts"), "read-route.ts", COMMON));
  // The paged journal's query parser (#429) — pure, over @arkaik/schema.
  write(
    "journal-page-query.js",
    transpile(src("lib", "services", "graph", "journal-page-query.ts"), "journal-page-query.ts", COMMON),
  );

  // The pollen chain (slice 3): support → contract → map, all pure; the feed
  // route below is what needs them. `@arkaik/schema` imports in map.ts are
  // type-only and elided, so no schema rewrite is required here.
  write("pollen-support.js", transpile(src("lib", "pollen", "support.ts"), "support.ts", COMMON));
  write(
    "pollen-contract.js",
    transpile(src("lib", "pollen", "contract.ts"), "contract.ts", [...COMMON, ["./support", "./pollen-support.js"]]),
  );
  write(
    "pollen-map.js",
    transpile(src("lib", "pollen", "map.ts"), "map.ts", [...COMMON, ["./contract", "./pollen-contract.js"]]),
  );

  const routes = {
    "projects-route.js": src("app", "api", "graph", "projects", "route.ts"),
    "project-route.js": src("app", "api", "graph", "projects", "[projectId]", "route.ts"),
    "mutations-route.js": src("app", "api", "graph", "projects", "[projectId]", "mutations", "route.ts"),
    "bundle-route.js": src("app", "api", "graph", "projects", "[projectId]", "bundle", "route.ts"),
    "nodes-route.js": src("app", "api", "graph", "projects", "[projectId]", "nodes", "route.ts"),
    "edges-route.js": src("app", "api", "graph", "projects", "[projectId]", "edges", "route.ts"),
    "journal-route.js": src("app", "api", "graph", "projects", "[projectId]", "journal", "route.ts"),
    "journal-stats-route.js": src("app", "api", "graph", "projects", "[projectId]", "journal", "stats", "route.ts"),
    "journal-page-route.js": src("app", "api", "graph", "projects", "[projectId]", "journal", "page", "route.ts"),
    "export-route.js": src("app", "api", "graph", "projects", "[projectId]", "export", "route.ts"),
    "pollen-route.js": src("app", "api", "graph", "projects", "[projectId]", "pollen", "route.ts"),
    "quality-events-route.js": src("app", "api", "graph", "projects", "[projectId]", "quality", "events", "route.ts"),
    "live-route.js": src("app", "api", "graph", "projects", "[projectId]", "live", "route.ts"),
    "screenshots-route.js": src("app", "api", "graph", "projects", "[projectId]", "screenshots", "route.ts"),
    "repos-route.js": src("app", "api", "graph", "projects", "[projectId]", "repos", "route.ts"),
    "shares-route.js": src("app", "api", "graph", "projects", "[projectId]", "shares", "route.ts"),
    "access-route.js": src("app", "api", "graph", "projects", "[projectId]", "access", "route.ts"),
    "weighing-events-route.js": src("app", "api", "graph", "projects", "[projectId]", "weighing", "events", "route.ts"),
  };
  for (const [out, from] of Object.entries(routes)) {
    write(out, transpile(from, "route.ts", COMMON));
  }

  for (const name of fs.readdirSync(BUILD_DIR)) {
    if (name.endsWith(".js")) delete require.cache[path.join(BUILD_DIR, name)];
  }

  const req = (name) => require(path.join(BUILD_DIR, name));
  const authStub = req("auth-module-stub.js");

  return {
    store: req("store.js"),
    shares: req("shares.js"),
    users: req("github-users.js"),
    tokens: req("tokens.js"),
    owners: req("owners.js"),
    auth: req("auth.js"),
    setSession: authStub.__setSession,
    LIST_PROJECTS: req("projects-route.js").GET,
    CREATE_PROJECT: req("projects-route.js").POST,
    GET_PROJECT: req("project-route.js").GET,
    PATCH_PROJECT: req("project-route.js").PATCH,
    DELETE_PROJECT: req("project-route.js").DELETE,
    MUTATE: req("mutations-route.js").POST,
    PUT_BUNDLE: req("bundle-route.js").PUT,
    GET_NODES: req("nodes-route.js").GET,
    GET_EDGES: req("edges-route.js").GET,
    GET_JOURNAL: req("journal-route.js").GET,
    APPEND_JOURNAL: req("journal-route.js").POST,
    GET_JOURNAL_STATS: req("journal-stats-route.js").GET,
    GET_JOURNAL_PAGE: req("journal-page-route.js").GET,
    EXPORT: req("export-route.js").GET,
    GET_POLLEN: req("pollen-route.js").GET,
    QUALITY_EVENTS: req("quality-events-route.js").POST,
    LIVE: req("live-route.js").POST,
    SCREENSHOTS: req("screenshots-route.js").POST,
    WEIGHING_EVENTS: req("weighing-events-route.js").POST,
    GET_REPOS: req("repos-route.js").GET,
    LINK_REPO: req("repos-route.js").POST,
    UNLINK_REPO: req("repos-route.js").DELETE,
    GET_SHARES: req("shares-route.js").GET,
    POST_SHARE: req("shares-route.js").POST,
    DELETE_SHARE: req("shares-route.js").DELETE,
    GET_ACCESS: req("access-route.js").GET,
  };
}

module.exports = { loadGraphApi, BUILD_DIR, SCHEMA_BUILD_DIR };
