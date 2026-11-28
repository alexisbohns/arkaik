#!/usr/bin/env node

/**
 * What the client knows about its own access to a project (read-only sharing):
 *
 *  - the remote provider reads `GET /projects/:id/access`, maps a viewer's
 *    `sharedBy`, and answers `undefined` on a 404 (a stranger and a revoked
 *    reader alike) while any other failure still throws;
 *  - the listing carries `access` / `sharedBy` through onto each summary;
 *  - the local and seed providers are always the owner;
 *  - the routing provider sends the question to the backend that owns the id;
 *  - the query entry (`projectAccessKey`/`projectAccessQueryOptions`) and the
 *    pure reading of it (`deriveProjectAccess`): FAIL CLOSED for a hosted id
 *    until the answer is known, always the owner for local and seed ids.
 */

const fs = require("fs");
const path = require("path");
const { loadProjectQueries, BUILD_DIR: QUERIES_BUILD_DIR } = require("./load-project-queries");
const { loadLocalProvider, BUILD_DIR: LOCAL_BUILD_DIR } = require("./load-local-provider");
const { loadSeedProvider, BUILD_DIR: SEED_BUILD_DIR } = require("./load-seed-provider");
const { loadRoutingProvider, BUILD_DIR: ROUTING_BUILD_DIR } = require("./load-routing-provider");

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`PASS: ${name}`);
  else {
    failures++;
    console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const json = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  json: async () => body,
});

/** A fetch stub that records each call and answers from a path → response map. */
function stubFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const answer = routes[url.replace(/^\/api\/graph/, "")];
    if (!answer) throw new Error(`unexpected fetch ${url}`);
    return answer;
  };
  return { fetchImpl, calls };
}

const SEED_PATH = path.join(__dirname, "..", "..", "seed", "arkaik-self-map.json");

async function main() {
  const { queries, remote } = loadProjectQueries();

  // --- remote: getProjectAccess ----------------------------------------------
  {
    const { fetchImpl, calls } = stubFetch({
      "/projects/prj_a/access": json(200, { access: "viewer", sharedBy: "Alice" }),
      "/projects/prj_b/access": json(200, { access: "owner" }),
      "/projects/prj_gone/access": json(404, { error: "not_found" }),
      "/projects/prj_down/access": json(500, { error: "boom" }),
    });
    const provider = remote.createRemoteProvider({ fetchImpl });

    const viewer = await provider.getProjectAccess("prj_a");
    check("a viewer's access carries who shared it", viewer && viewer.access === "viewer" && viewer.sharedBy === "Alice", JSON.stringify(viewer));
    check("it asks the access route, once", calls.length === 1 && calls[0].url === "/api/graph/projects/prj_a/access", JSON.stringify(calls));

    const owner = await provider.getProjectAccess("prj_b");
    check("an owner's access has no sharedBy", owner && owner.access === "owner" && !("sharedBy" in owner), JSON.stringify(owner));

    check("a 404 is undefined (stranger or revoked)", (await provider.getProjectAccess("prj_gone")) === undefined);

    let thrown = null;
    try {
      await provider.getProjectAccess("prj_down");
    } catch (err) {
      thrown = err;
    }
    check("a 500 still throws, not mistaken for no access", thrown instanceof remote.RemoteProviderError && thrown.status === 500);
  }

  // --- remote: listProjects carries access -------------------------------------
  {
    const row = (id, extra = {}) => ({ id, title: id, nodeCount: 1, edgeCount: 0, createdAt: "c", updatedAt: "u", ...extra });
    const { fetchImpl } = stubFetch({
      "/projects": json(200, {
        projects: [row("prj_own", { access: "owner" }), row("prj_shared", { access: "viewer", sharedBy: "Alice" }), row("prj_old")],
      }),
    });
    const summaries = await remote.createRemoteProvider({ fetchImpl }).listProjects();
    const by = Object.fromEntries(summaries.map((s) => [s.project.id, s]));
    check("an owned row keeps access: owner", by.prj_own.access === "owner" && !("sharedBy" in by.prj_own), JSON.stringify(by.prj_own));
    check("a shared row carries viewer + sharedBy", by.prj_shared.access === "viewer" && by.prj_shared.sharedBy === "Alice", JSON.stringify(by.prj_shared));
    check("a row without access leaves it absent", !("access" in by.prj_old) && !("sharedBy" in by.prj_old));
  }

  // --- local and seed are the owner ------------------------------------------------
  {
    const { localProvider } = loadLocalProvider();
    const local = await localProvider.getProjectAccess("anything");
    check("the local provider is the owner", local && local.access === "owner" && !("sharedBy" in local), JSON.stringify(local));

    const { createSeedProvider } = loadSeedProvider();
    const seed = createSeedProvider(() => JSON.parse(fs.readFileSync(SEED_PATH, "utf8")));
    const seeded = await seed.getProjectAccess("arkaik-self-map");
    check("the seed provider is the owner", seeded && seeded.access === "owner" && !("sharedBy" in seeded), JSON.stringify(seeded));
  }

  // --- routing -----------------------------------------------------------------------
  {
    const { routing } = loadRoutingProvider();
    const answering = (tag) => ({
      getProjectAccess: async (id) => ({ access: "viewer", sharedBy: `${tag}:${id}` }),
    });
    const router = routing.createRoutingProvider({
      local: answering("local"),
      remote: answering("remote"),
      seed: answering("seed"),
      isRemoteAvailable: () => true,
    });
    check("a hosted id asks the remote provider", (await router.getProjectAccess("prj_x")).sharedBy === "remote:prj_x");
    check("the seed id asks the seed provider", (await router.getProjectAccess("arkaik-self-map")).sharedBy === "seed:arkaik-self-map");
    check("any other id asks the local provider", (await router.getProjectAccess("local-1")).sharedBy === "local:local-1");
  }

  // --- the query entry ---------------------------------------------------------------------
  {
    const { projectAccessKey, projectAccessQueryOptions, projectKey, deriveProjectAccess } = queries;
    check("the access key sits under the project's key", JSON.stringify(projectAccessKey("p").slice(0, 2)) === JSON.stringify(projectKey("p")));
    check("it is its own entry, not a bundle or a journal", JSON.stringify(projectAccessKey("p")) === '["project","p","access"]');
    check(
      "a hosted project polls its access, a local one does not",
      projectAccessQueryOptions("prj_a").refetchInterval === 60_000 && projectAccessQueryOptions("local-1").refetchInterval === false,
    );

    // deriveProjectAccess(projectId, data, pending)
    const viewer = { access: "viewer", sharedBy: "Alice" };
    const owner = { access: "owner" };
    const read = (id, data, pending) => deriveProjectAccess(id, data, pending);

    const loading = read("prj_a", undefined, true);
    check("hosted + loading fails closed: viewer, loading", loading.access === "viewer" && loading.loading === true, JSON.stringify(loading));
    const known = read("prj_a", owner, false);
    check("hosted + owner answer is the owner", known.access === "owner" && known.loading === false, JSON.stringify(known));
    const shared = read("prj_a", viewer, false);
    check("hosted + viewer answer keeps sharedBy", shared.access === "viewer" && shared.sharedBy === "Alice" && shared.loading === false, JSON.stringify(shared));
    const gone = read("prj_a", null, false);
    check("hosted + 404 (null) fails closed, not loading", gone.access === "viewer" && gone.loading === false, JSON.stringify(gone));
    const failed = read("prj_a", undefined, false);
    check("hosted + a failed read fails closed", failed.access === "viewer" && failed.loading === false, JSON.stringify(failed));
    check("local is always the owner, even loading", read("local-1", undefined, true).access === "owner" && read("local-1", undefined, true).loading === false);
    check("seed is always the owner", read("arkaik-self-map", undefined, true).access === "owner");
    check("an empty id is the owner (no hosted project to protect)", read("", undefined, true).access === "owner");
  }

  for (const dir of [QUERIES_BUILD_DIR, LOCAL_BUILD_DIR, SEED_BUILD_DIR, ROUTING_BUILD_DIR]) {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  if (failures > 0) {
    console.log(`\n${failures} project-access test(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll project-access tests passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
