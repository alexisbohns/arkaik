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

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Lets every fetch, the persister's scheduled writes and the cache's deferred cleanup run. */
async function settle(client) {
  for (let i = 0; i < 50; i++) {
    await tick();
    if (client.isFetching() === 0) {
      for (let j = 0; j < 5; j++) await tick();
      if (client.isFetching() === 0) return;
    }
  }
}

function memoryStorage() {
  const rows = new Map();
  return {
    rows,
    getItem: async (key) => rows.get(key),
    setItem: async (key, value) => {
      rows.set(key, structuredClone(value));
    },
    removeItem: async (key) => {
      rows.delete(key);
    },
    entries: async () => [...rows.entries()],
  };
}

const ISO = "2026-01-01T00:00:00.000Z";
const makeBundle = (id) => ({
  schema_version: 3,
  project: { id, title: id, created_at: ISO, updated_at: ISO },
  nodes: [{ id: "V-a", project_id: id, species: "view", title: "a", status: "idea", platforms: ["web"] }],
  edges: [],
});

const SEED_PATH = path.join(__dirname, "..", "..", "seed", "arkaik-self-map.json");

async function main() {
  const loadedHandles = loadProjectQueries();
  const { queries, remote } = loadedHandles;
  const journalQueryOptionsFor = (id) => queries.journalQueryOptions(id, null);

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

  // --- the listing as placeholder: no owner flash, still fail-closed -----------------------
  {
    const { projectAccessKey, projectAccessQueryOptions, projectsKey, deriveProjectAccess, accessFromListing } = queries;
    const { createQueryClient, setQueryClientForTests } = loadedHandles.queryClient;
    const { QueryObserver } = require("@tanstack/query-core");
    const row = (id, extra) => ({ project: { id, title: id }, nodeCount: 0, edgeCount: 0, hosted: true, ...extra });

    const client = createQueryClient();
    setQueryClientForTests(client);
    check("no listing: no placeholder", accessFromListing(client, "prj_own") === undefined);
    client.setQueryData(projectsKey(), [
      row("prj_own", { access: "owner" }),
      row("prj_shared", { access: "viewer", sharedBy: "Alice" }),
      row("prj_old"),
    ]);
    const ownPh = accessFromListing(client, "prj_own");
    check("the listing's owner row is an owner placeholder", ownPh?.access === "owner" && !("sharedBy" in ownPh), JSON.stringify(ownPh));
    const sharedPh = accessFromListing(client, "prj_shared");
    check("the listing's viewer row keeps sharedBy", sharedPh?.access === "viewer" && sharedPh.sharedBy === "Alice", JSON.stringify(sharedPh));
    check("a row with no access gives no placeholder", accessFromListing(client, "prj_old") === undefined);
    check("a project missing from the listing gives no placeholder", accessFromListing(client, "prj_absent") === undefined);

    // The server never answers here: what the observer shows before it does is the placeholder.
    loadedHandles.setProvider({ getProjectAccess: () => new Promise(() => {}) });
    const observe = (id) => {
      const observer = new QueryObserver(client, { ...projectAccessQueryOptions(id), refetchInterval: false });
      const result = observer.getOptimisticResult(observer.options);
      return { result, derived: deriveProjectAccess(id, result.data, result.isPending) };
    };
    const own = observe("prj_own");
    check(
      "an owner arriving from the listing sees owner at once (no viewer flash)",
      own.result.isPlaceholderData === true && own.derived.access === "owner",
      JSON.stringify(own.derived),
    );
    const absent = observe("prj_absent");
    check("a project not in the listing still fails closed while in flight", absent.derived.access === "viewer" && absent.derived.loading === true, JSON.stringify(absent.derived));
    check("the placeholder is never written to the cache (so never persisted)", client.getQueryData(projectAccessKey("prj_own")) === undefined);
    client.clear();
    setQueryClientForTests(null);
  }


  // --- the reader's refusal ---------------------------------------------------------------------
  {
    const { toasts } = loadedHandles;
    const refuse = (body) => async () => json(403, body);
    const mutate = (body) => remote.createRemoteProvider({ fetchImpl: refuse(body) }).applyMutations("prj_a", []);

    toasts.length = 0;
    let thrown = null;
    try {
      await mutate({ error: "read_only" });
    } catch (err) {
      thrown = err;
    }
    check(
      "a 403 read_only toasts the exact copy, once",
      toasts.length === 1 && toasts[0] === "This project is shared with you read-only.",
      JSON.stringify(toasts),
    );
    check(
      "…and the write still rejects, with the server's body",
      thrown instanceof remote.RemoteProviderError && thrown.status === 403 && thrown.body.error === "read_only",
    );

    toasts.length = 0;
    for (const [status, body] of [[403, { error: "session_required" }], [404, { error: "not_found" }], [500, { error: "read_only" }]]) {
      try {
        await remote.createRemoteProvider({ fetchImpl: async () => json(status, body) }).applyMutations("prj_a", []);
      } catch {
        /* expected */
      }
    }
    check("any other refusal stays silent", toasts.length === 0, JSON.stringify(toasts));
  }

  // --- a revoked reader's cache -------------------------------------------------------------------
  {
    const { bundleKey, bundleQueryOptions, journalKey, journalStatsKey, journalPagesKey, projectAccessKey, projectsKey } = queries;
    const { createQueryClient, setQueryClientForTests } = loadedHandles.queryClient;
    const hosted = "prj_x";
    const clients = [];
    const entry = (id) => ({ bundle: makeBundle(id), version: "1", etag: 'W/"1.0"' });
    const refetch = async (client, id) => {
      await client.fetchQuery({ ...bundleQueryOptions(id), staleTime: 0 }).catch(() => undefined);
      await settle(client);
    };

    // The server now says 404 for everything.
    loadedHandles.setProvider({ getProject: async () => undefined });

    const client = createQueryClient();
    clients.push(client);
    setQueryClientForTests(client);
    client.setQueryData(bundleKey(hosted), entry(hosted));
    client.setQueryData(journalKey(hosted, null), { events: [], etag: null });
    client.setQueryData(journalStatsKey(hosted), { stats: {}, etag: null });
    client.setQueryData(journalPagesKey(hosted, null), { pages: [], pageParams: [] });
    client.setQueryData(projectAccessKey(hosted), { access: "viewer", sharedBy: "Alice" });
    client.setQueryData(bundleKey("prj_other"), entry("prj_other"));
    client.setQueryData(projectsKey(), []);
    await refetch(client, hosted);

    check("a loaded hosted project that now 404s loses its bundle", client.getQueryData(bundleKey(hosted)) === undefined);
    check(
      "…its journals, stats, pages and access answer too",
      [journalKey(hosted, null), journalStatsKey(hosted), journalPagesKey(hosted, null), projectAccessKey(hosted)].every(
        (k) => client.getQueryData(k) === undefined,
      ),
    );
    check("…while another project's cache is untouched", client.getQueryData(bundleKey("prj_other")) !== undefined);
    check("…and the projects list is invalidated, so the project leaves it", client.getQueryState(projectsKey())?.isInvalidated === true);

    // A project that never loaded is just not found: nothing to revoke.
    const fresh = createQueryClient();
    clients.push(fresh);
    setQueryClientForTests(fresh);
    fresh.setQueryData(projectsKey(), []);
    await refetch(fresh, "prj_never");
    check("a 404 on a project never loaded stays a null entry", fresh.getQueryData(bundleKey("prj_never")) === null);
    check("…and does not invalidate the list", fresh.getQueryState(projectsKey())?.isInvalidated === false);

    // A local project that goes missing is not a revoked share.
    const local = createQueryClient();
    clients.push(local);
    setQueryClientForTests(local);
    local.setQueryData(bundleKey("local-1"), entry("local-1"));
    local.setQueryData(projectsKey(), []);
    await refetch(local, "local-1");
    check("a missing local project is left alone", local.getQueryData(bundleKey("local-1")) === null && local.getQueryState(projectsKey())?.isInvalidated === false);

    // The persisted copy goes with it (Review Focus 5).
    const { persistence } = loadedHandles;
    const storage = memoryStorage();
    const kept = createQueryClient();
    clients.push(kept);
    setQueryClientForTests(kept);
    persistence.installQueryPersistence(kept, { storage, accountKnown: async () => "u1" });
    loadedHandles.setProvider({
      getProject: async () => {
        throw new Error("hosted reads are conditional");
      },
      readProject: async (id) => ({ status: "fresh", value: makeBundle(id), etag: 'W/"1.0"', version: "1" }),
      readJournal: async () => ({ status: "fresh", value: [], etag: null }),
    });
    await kept.fetchQuery(bundleQueryOptions(hosted));
    await kept.fetchQuery(journalQueryOptionsFor(hosted));
    await settle(kept);
    check("the reader's visit kept a bundle and a journal row", storage.rows.size === 2, JSON.stringify([...storage.rows.keys()]));

    // Next visit, after revocation: the row paints, the server says 404.
    kept.removeQueries({ queryKey: ["project", hosted] });
    loadedHandles.setProvider({ readProject: async () => ({ status: "missing" }), getProject: async () => undefined });
    const observer = new loadedHandles.core.QueryObserver(kept, bundleQueryOptions(hosted));
    const unsubscribe = observer.subscribe(() => {});
    await settle(kept);
    unsubscribe();
    check("a revoked reader's next visit drops the persisted bundle and journal", storage.rows.size === 0, JSON.stringify([...storage.rows.keys()]));
    check("…and the cached bundle is gone from memory too", kept.getQueryData(bundleKey(hosted)) === undefined);
    setQueryClientForTests(null);
    for (const c of clients) c.clear();
  }

  for (const dir of [QUERIES_BUILD_DIR, LOCAL_BUILD_DIR, SEED_BUILD_DIR, ROUTING_BUILD_DIR]) {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  if (failures > 0) {
    console.log(`\n${failures} project-access test(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll project-access tests passed.");
  // A query removed from the cache while its last fetch settles re-arms its
  // 30-minute gc timer (query-core's `scheduleGc` on a detached query). It is
  // harmless in a browser and would only hold this process open.
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
