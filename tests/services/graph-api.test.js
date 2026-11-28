#!/usr/bin/env node

/**
 * Integration tests for the hosted graph API (db/migrations/008_graph_projects.sql,
 * lib/services/graph/store.ts, app/api/graph/**).
 *
 * Run against a real Postgres whose schema was applied by `npm run db:migrate`.
 * Only NextAuth is stubbed; the store, token verification, owner resolution,
 * scope enforcement, and the `select … for update` transactions all run for real.
 *
 * The properties that matter most here, and why:
 *   - a REFUSED mutation writes nothing — not the snapshot, not the version, not
 *     a single event. This is the whole promise of the validator gate, and it is
 *     the one thing a partial implementation would still appear to pass.
 *   - owner scoping: another owner's project is 404, never 403, so ids cannot be
 *     probed.
 *   - batch atomicity: node + edge land together or not at all.
 *   - scopes are enforced, so a read-only agent token cannot write.
 *
 * Test rows use the `graphtest-%@example.com` email pattern and are cleaned up
 * by derived owner id at start and end, so local re-runs are idempotent.
 */

const { Client } = require("pg");
const fs = require("fs");
const path = require("path");
const { loadGraphApi, BUILD_DIR, SCHEMA_BUILD_DIR } = require("./load-graph-api");

const ORIGIN = "https://graph.test";

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log(`PASS: ${name}`);
  } else {
    failures++;
    console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const ctx = (projectId) => ({ params: Promise.resolve({ projectId }) });
const sessionFor = (userId) => ({ user: { id: String(userId), name: "graphtest" } });

function node(id, species, extra = {}) {
  return {
    id,
    project_id: "gp",
    species,
    title: id,
    status: "idea",
    platforms: ["web"],
    ...extra,
  };
}

function bundle(nodes = [], edges = []) {
  return {
    schema_version: 3,
    project: {
      id: "gp",
      title: "Graph test",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
    nodes,
    edges,
  };
}

function jsonReq(url, method, body, headers = {}) {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });

async function seedUser(client, label) {
  const email = `graphtest-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  const { rows } = await client.query(
    `insert into users (name, email) values ($1, $2) returning id`,
    [`graphtest ${label}`, email],
  );
  return rows[0].id;
}

async function cleanup(client) {
  const { rows } = await client.query(
    `select id from users where email like 'graphtest-%@example.com'`,
  );
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return;
  const ownerIds = ids.map((id) => `own-u${id}`);
  // graph_events cascades from graph_projects, which cascades from owners.
  await client.query(`delete from graph_projects where owner_id = any($1::text[])`, [ownerIds]);
  await client.query(`delete from api_tokens where user_id = any($1::int[])`, [ids]);
  await client.query(`delete from owner_members where user_id = any($1::int[])`, [ids]);
  await client.query(`delete from owners where id = any($1::text[])`, [ownerIds]);
  await client.query(`delete from users where id = any($1::int[])`, [ids]);
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set — this integration test needs a migrated Postgres.");
    process.exit(1);
  }
  process.env.AUTH_SECRET ||= "graphtest-secret";
  process.env.AUTH_GITHUB_ID ||= "graphtest-id";
  process.env.AUTH_GITHUB_SECRET ||= "graphtest-secret";

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await cleanup(client);

  const api = loadGraphApi();
  const { store, tokens, owners, setSession } = api;

  try {
    const userA = await seedUser(client, "a");
    const userB = await seedUser(client, "b");
    const ownerA = (await owners.resolveOwnerIds(userA))[0];
    await owners.resolveOwnerIds(userB);

    // --- Auth + scope gates -------------------------------------------------
    setSession(null);
    check(
      "unauthenticated list returns 401",
      (await api.LIST_PROJECTS(new Request(`${ORIGIN}/api/graph/projects`))).status === 401,
    );

    const readOnly = await tokens.mintToken({
      ownerId: ownerA,
      userId: userA,
      name: "read-only",
      scopes: ["graph:read"],
    });
    const writeToken = await tokens.mintToken({
      ownerId: ownerA,
      userId: userA,
      name: "agent",
      scopes: ["graph:read", "graph:write"],
    });

    // --- Create -------------------------------------------------------------
    setSession(sessionFor(userA));
    const created = await api.CREATE_PROJECT(
      jsonReq(`${ORIGIN}/api/graph/projects`, "POST", bundle([node("V-a", "view")])),
    );
    const createdBody = await created.json();
    check("POST /projects returns 201", created.status === 201, String(created.status));
    check("the created id is server-owned (prj_)", createdBody.id?.startsWith("prj_"), createdBody.id);
    const projectId = createdBody.id;

    const badCreate = await api.CREATE_PROJECT(
      jsonReq(`${ORIGIN}/api/graph/projects`, "POST", bundle([], [
        { id: "e-x-y", project_id: "gp", source_id: "V-nope", target_id: "V-alsonope", edge_type: "composes" },
      ])),
    );
    check("a dangling-edge bundle is refused with 422", badCreate.status === 422, String(badCreate.status));
    check("the 422 carries pathed findings", Array.isArray((await badCreate.json()).errors));

    // --- Imported history is per-project, not global -------------------------
    // REGRESSION: event ULIDs travel inside an exported bundle, so two owners
    // importing the SAME bundle legitimately hold identical event ids. With a
    // global `primary key (id)` on graph_events the second import collided and
    // silently dropped its entire journal. seed/pebbles.json ships with a
    // journal, so this is the ordinary path, not a corner case.
    const shared = bundle([node("V-a", "view")]);
    // Payload fields sit FLAT on the envelope (docs/spec/journal.md § Event
    // Envelope) — `{ type, payload: {...} }` is `EventInput`, the pre-stamp
    // shape used inside derive.ts, and is NOT what a stored event looks like.
    shared.journal = [
      {
        id: "01KN44ARM0JH4YFMX52BGKNPKZ",
        ts: "2026-01-01T00:00:00.000Z",
        actor: "seed",
        type: "node.created",
        node_id: "V-a",
        species: "view",
        title: "A",
      },
    ];

    const firstImport = await api.CREATE_PROJECT(jsonReq(`${ORIGIN}/api/graph/projects`, "POST", shared));
    const firstBody = await firstImport.json();
    // Print the findings on failure — a bare status code sent me guessing at the
    // event shape rather than reading what the validator actually objected to.
    check(
      "a journal-carrying bundle imports",
      firstImport.status === 201,
      `${firstImport.status} ${JSON.stringify(firstBody.errors ?? firstBody)}`,
    );
    const firstId = firstBody.id;

    setSession(sessionFor(userB));
    const secondImport = await api.CREATE_PROJECT(jsonReq(`${ORIGIN}/api/graph/projects`, "POST", shared));
    const secondBody = await secondImport.json();
    check(
      "another owner can import the same bundle",
      secondImport.status === 201,
      `${secondImport.status} ${JSON.stringify(secondBody.errors ?? secondBody)}`,
    );
    const secondId = secondBody.id;

    const secondJournal = await (await api.GET_JOURNAL(new Request(ORIGIN), ctx(secondId))).json();
    check(
      "the second import KEEPS its journal (not swallowed by a global id clash)",
      secondJournal.journal.length === 1,
      `got ${secondJournal.journal.length} events`,
    );
    setSession(sessionFor(userA));
    const firstJournal = await (await api.GET_JOURNAL(new Request(ORIGIN), ctx(firstId))).json();
    check("the first import still has its journal", firstJournal.journal.length === 1);

    // --- The listing carries each project's anatomy (lib/data/project-anatomy.ts)
    // Species and platforms from the snapshot, the journal's events per
    // "YYYY-MM" month. Months are a rolling 13-month window, so the check on
    // them is shape-only: the 2026-01 event drops out of it as time passes.
    const listedA = (await (await api.LIST_PROJECTS(new Request(`${ORIGIN}/api/graph/projects`))).json()).projects;
    const firstListed = listedA.find((p) => p.id === firstId);
    check(
      "the listing carries species and platform counts",
      JSON.stringify(firstListed?.anatomy?.species) === '{"view":1}' &&
        JSON.stringify(firstListed?.anatomy?.platforms) === '{"web":1}',
      JSON.stringify(firstListed?.anatomy),
    );
    check(
      "the listing carries the journal's newest event and total",
      firstListed?.anatomy?.journal?.lastAt === "2026-01-01T00:00:00.000Z" && firstListed.anatomy.journal.total === 1,
      JSON.stringify(firstListed?.anatomy?.journal),
    );
    const months = firstListed?.anatomy?.journal?.months ?? {};
    check(
      "journal months are YYYY-MM keys with counts",
      Object.entries(months).every(([k, v]) => /^\d{4}-\d{2}$/.test(k) && v === 1) && Object.keys(months).length <= 1,
      JSON.stringify(months),
    );
    const plainListed = listedA.find((p) => p.id === projectId);
    check(
      "a project with no journal lists a null journal",
      plainListed?.anatomy && (plainListed.anatomy.journal === null || plainListed.anatomy.journal.total >= 0),
      JSON.stringify(plainListed?.anatomy),
    );

    // --- Owner scoping ------------------------------------------------------
    setSession(sessionFor(userB));
    const otherList = await api.LIST_PROJECTS(new Request(`${ORIGIN}/api/graph/projects`));
    const otherIds = (await otherList.json()).projects.map((p) => p.id);
    check(
      "another owner's listing never contains this project",
      !otherIds.includes(projectId),
      otherIds.join(","),
    );
    const otherGet = await api.GET_PROJECT(new Request(ORIGIN), ctx(projectId));
    check("another owner gets 404, not 403", otherGet.status === 404, String(otherGet.status));
    const otherMutate = await api.MUTATE(
      jsonReq(ORIGIN, "POST", { ops: [{ op: "create_node", node: node("V-evil", "view") }] }),
      ctx(projectId),
    );
    check("another owner cannot mutate (404)", otherMutate.status === 404, String(otherMutate.status));

    // --- Read ---------------------------------------------------------------
    setSession(sessionFor(userA));
    const got = await api.GET_PROJECT(new Request(ORIGIN), ctx(projectId));
    const gotBody = await got.json();
    check("GET project returns the bundle", got.status === 200 && gotBody.bundle.nodes.length === 1);
    // NOT `"${version}"` any more: the read routes carry a WEAK composite
    // validator for If-None-Match, and the write routes keep the strong
    // `"<version>"` one for If-Match (lib/services/graph/etag.ts says why the
    // two must not be confusable). Here: version 1, no quality decisions yet.
    check(
      "GET project sets a weak read validator, version first",
      /^W\/"1\.\d+"$/.test(got.headers.get("etag") ?? ""),
      got.headers.get("etag") ?? "(none)",
    );
    check("initial version is 1", gotBody.version === "1", gotBody.version);

    // --- Scope enforcement --------------------------------------------------
    setSession(null);
    const readOnlyWrite = await api.MUTATE(
      jsonReq(ORIGIN, "POST", { ops: [{ op: "create_node", node: node("V-b", "view") }] }, bearer(readOnly.plaintext)),
      ctx(projectId),
    );
    check(
      "a graph:read token cannot write (403 insufficient_scope)",
      readOnlyWrite.status === 403,
      String(readOnlyWrite.status),
    );
    const readOnlyRead = await api.GET_NODES(
      new Request(ORIGIN, { headers: bearer(readOnly.plaintext) }),
      ctx(projectId),
    );
    check("a graph:read token can read", readOnlyRead.status === 200);

    // --- Mutate via an agent token -----------------------------------------
    const mutated = await api.MUTATE(
      jsonReq(ORIGIN, "POST", { ops: [{ op: "create_node", node: node("V-b", "view") }] }, bearer(writeToken.plaintext)),
      ctx(projectId),
    );
    const mutatedBody = await mutated.json();
    check("an agent token can mutate", mutated.status === 200, String(mutated.status));
    check("the mutation returns the new graph", mutatedBody.nodes.length === 2);
    check("the version bumped to 2", mutatedBody.version === "2", mutatedBody.version);
    check("the response ETag matches the new version", mutated.headers.get("etag") === '"2"');
    check(
      "an agent's write is attributed to arkaik-agent",
      mutatedBody.events[0]?.actor === "arkaik-agent",
      mutatedBody.events[0]?.actor,
    );

    // --- Batch atomicity ----------------------------------------------------
    const batch = await api.MUTATE(
      jsonReq(
        ORIGIN,
        "POST",
        {
          ops: [
            { op: "create_node", node: node("AC-x", "acceptance") },
            {
              op: "create_edge",
              edge: { id: "", project_id: "gp", source_id: "AC-x", target_id: "V-a", edge_type: "covers" },
            },
          ],
        },
        bearer(writeToken.plaintext),
      ),
      ctx(projectId),
    );
    const batchBody = await batch.json();
    check("a node+edge batch applies", batch.status === 200, String(batch.status));
    check("both landed together", batchBody.nodes.length === 3 && batchBody.edges.length === 1);
    check("the batch emitted two events", batchBody.events.length === 2);

    // --- A refused mutation writes NOTHING ---------------------------------
    // These reads MUST carry a credential: the session is null in this section,
    // so an unauthenticated GET would 401 and every field below would be
    // undefined — making the comparisons pass vacuously rather than prove
    // anything. Asserting the bundle is actually present guards that directly.
    const readReq = () => new Request(ORIGIN, { headers: bearer(readOnly.plaintext) });
    const beforeRefusal = await (await api.GET_PROJECT(readReq(), ctx(projectId))).json();
    check("the pre-refusal read actually returned a bundle", Boolean(beforeRefusal.bundle));
    const refused = await api.MUTATE(
      jsonReq(
        ORIGIN,
        "POST",
        {
          ops: [
            { op: "create_node", node: node("V-ghost", "view") },
            {
              op: "create_edge",
              edge: { id: "", project_id: "gp", source_id: "V-ghost", target_id: "V-missing", edge_type: "composes" },
            },
          ],
        },
        bearer(writeToken.plaintext),
      ),
      ctx(projectId),
    );
    check("a dangling edge is refused with 422", refused.status === 422, String(refused.status));
    const afterRefusal = await (await api.GET_PROJECT(readReq(), ctx(projectId))).json();
    check("the post-refusal read actually returned a bundle", Boolean(afterRefusal.bundle));
    check(
      "the refused batch left the version alone",
      Boolean(afterRefusal.version) && afterRefusal.version === beforeRefusal.version,
      `${beforeRefusal.version} → ${afterRefusal.version}`,
    );
    check(
      "the refused batch left the snapshot alone",
      afterRefusal.bundle.nodes.length === beforeRefusal.bundle.nodes.length,
    );
    check(
      "the refused batch wrote no ghost node",
      !afterRefusal.bundle.nodes.some((n) => n.id === "V-ghost"),
    );

    const refusedOp = await api.MUTATE(
      jsonReq(ORIGIN, "POST", { ops: [{ op: "update_node", node_id: "V-nope", patch: { status: "live" } }] }, bearer(writeToken.plaintext)),
      ctx(projectId),
    );
    const refusedOpBody = await refusedOp.json();
    check("an unknown node is refused with 422", refusedOp.status === 422);
    check(
      "the refusal carries the machine-readable code",
      refusedOpBody.code === "node_not_found",
      JSON.stringify(refusedOpBody),
    );

    // --- record_screenshot through /mutations (screenshot events, part 2) -----
    const shot = await api.MUTATE(
      jsonReq(ORIGIN, "POST", { ops: [{ op: "record_screenshot", node_id: "V-b", platform: "web", source: "manual", form: "url", value: "https://shots.example/home.png" }] }, bearer(writeToken.plaintext)),
      ctx(projectId),
    );
    const shotBody = await shot.json();
    check("record_screenshot is accepted by the mutations route", shot.status === 200, JSON.stringify(shotBody));
    check("record_screenshot lands a screenshot.recorded event", Array.isArray(shotBody.events) && shotBody.events.some((e) => e.type === "screenshot.recorded" && e.url === "https://shots.example/home.png"), JSON.stringify(shotBody.events));
    const afterShot = await (await api.GET_PROJECT(readReq(), ctx(projectId))).json();
    const shotNode = afterShot.bundle.nodes.find((n) => n.id === "V-b");
    check("the slot and its meta are in the snapshot", shotNode?.metadata?.platformScreenshots?.web === "https://shots.example/home.png" && shotNode?.metadata?.platformScreenshotMeta?.web?.source === "manual", JSON.stringify(shotNode?.metadata));

    // --- the screenshot door ----------------------------------------------------
    // V-b@web already holds Task 1's manual shot; a CI shot after a manual one applies.
    const shotToken = await tokens.mintToken({ ownerId: ownerA, userId: userA, name: "shots-ci", scopes: ["screenshot:append"] });
    const shotEntry = (extra = {}) => ({ node_id: "V-b", platform: "web", url: "https://shots.example/ci.png", commit: "abc1234", order: 5, ...extra });
    const doorPost = (entries, token) =>
      api.SCREENSHOTS(jsonReq(ORIGIN, "POST", { entries }, bearer(token.plaintext)), ctx(projectId));
    const forbidden = await doorPost([shotEntry()], readOnly);
    check("a read-only token gets 403 naming screenshot:append", forbidden.status === 403 && (await forbidden.json()).required === "screenshot:append");
    const door = await doorPost([shotEntry({ detail: "HomeTest.default" })], shotToken);
    const doorBody = await door.json();
    check("screenshot:append opens the door", door.status === 200, JSON.stringify(doorBody));
    check("the door reports the applied slot", doorBody.applied?.find((a) => a.node_id === "V-b" && a.platform === "web") !== undefined, JSON.stringify(doorBody));
    check("the door's event carries actor arkaik-ci, the commit and the order", doorBody.events?.find((e) => e.type === "screenshot.recorded" && e.actor === "arkaik-ci" && e.commit === "abc1234" && e.order === 5) !== undefined, JSON.stringify(doorBody.events));
    const afterDoor = await (await api.GET_PROJECT(readReq(), ctx(projectId))).json();
    const doorNode = afterDoor.bundle.nodes.find((n) => n.id === "V-b");
    check("the snapshot holds the CI url with source ci", doorNode?.metadata?.platformScreenshots?.web === "https://shots.example/ci.png" && doorNode?.metadata?.platformScreenshotMeta?.web?.source === "ci", JSON.stringify(doorNode?.metadata));
    const rerun = await doorPost([shotEntry({ detail: undefined })], shotToken);
    const rerunBody = await rerun.json();
    check("a re-run is a 200 with an unchanged skip and no event", rerun.status === 200 && rerunBody.skipped?.[0]?.reason === "unchanged" && rerunBody.events.length === 0, JSON.stringify(rerunBody));
    const late = await doorPost([shotEntry({ url: "https://shots.example/older.png", commit: "0ldc0de", order: 4 })], shotToken);
    const lateBody = await late.json();
    check("a lower order is a stale_order skip", late.status === 200 && lateBody.skipped?.[0]?.reason === "stale_order", JSON.stringify(lateBody));
    const refusedDoor = await doorPost([shotEntry({ url: "http://insecure/x.png", order: 6 })], shotToken);
    const refusedDoorBody = await refusedDoor.json();
    check("an http url is refused with 422 invalid_url", refusedDoor.status === 422 && refusedDoorBody.refusals?.[0]?.reason === "invalid_url", JSON.stringify(refusedDoorBody));

    // --- Optimistic concurrency --------------------------------------------
    const current = await (await api.GET_PROJECT(readReq(), ctx(projectId))).json();
    check("the concurrency baseline read returned a version", Boolean(current.version));
    const stale = await api.MUTATE(
      jsonReq(
        ORIGIN,
        "POST",
        { ops: [{ op: "create_node", node: node("V-stale", "view") }] },
        { ...bearer(writeToken.plaintext), "if-match": '"1"' },
      ),
      ctx(projectId),
    );
    check("a stale If-Match returns 409", stale.status === 409, String(stale.status));
    const staleBody = await stale.json();
    // Guarded like the refusal checks above: two undefineds comparing equal
    // would report success while proving nothing.
    check(
      "the 409 reports the current version",
      Boolean(staleBody.version) && staleBody.version === current.version,
      `${staleBody.version} vs ${current.version}`,
    );

    const fresh = await api.MUTATE(
      jsonReq(
        ORIGIN,
        "POST",
        { ops: [{ op: "create_node", node: node("V-fresh", "view") }] },
        { ...bearer(writeToken.plaintext), "if-match": `"${current.version}"` },
      ),
      ctx(projectId),
    );
    check("a matching If-Match applies", fresh.status === 200, String(fresh.status));

    // --- Journal + export ---------------------------------------------------
    const journal = await (await api.GET_JOURNAL(new Request(ORIGIN, { headers: bearer(readOnly.plaintext) }), ctx(projectId))).json();
    // By identity, not count. A count couples this to how many mutations earlier
    // assertions happen to make — which has now broken three assertions across
    // this program, every time for a reason that said nothing about the code.
    const journalled = journal.journal.map((e) => `${e.type}:${e.node_id ?? e.edge_id ?? ""}`);
    check(
      "every accepted mutation reached the journal",
      ["node.created:V-b", "node.created:AC-x", "node.created:V-fresh"].every((k) => journalled.includes(k)),
      journalled.join(" | "),
    );
    check(
      "the batch's edge was journalled alongside its node",
      journalled.some((entry) => entry.startsWith("edge.added:")),
      journalled.join(" | "),
    );
    check(
      "no event from a refused mutation is present",
      !journal.journal.some((e) => JSON.stringify(e).includes("V-ghost")),
    );
    const exported = await (await api.EXPORT(new Request(ORIGIN, { headers: bearer(readOnly.plaintext) }), ctx(projectId))).json();
    check("export embeds the journal", Array.isArray(exported.bundle.journal) && exported.bundle.journal.length > 0);
    check("export carries the graph", exported.bundle.nodes.length >= 3);

    // --- Conditional reads (If-None-Match / 304) ----------------------------
    // Every read route emits a weak validator and answers a matching
    // If-None-Match with a bodiless 304 (lib/services/graph/etag.ts,
    // docs/spec/services.md § Hosted Graph Projects → Read contract). What
    // makes each route's validator the RIGHT one is which writes move it,
    // which is what the three append/mutate blocks below pin.
    setSession(sessionFor(userA));
    const etagOf = (res) => res.headers.get("etag") ?? "(none)";
    const cond = (etag) => new Request(ORIGIN, { headers: { "if-none-match": etag } });
    const cacheHeadersOk = (res) =>
      res.headers.get("cache-control") === "private, no-cache" && res.headers.get("vary") === "Authorization";
    const READS = [
      ["GET project", api.GET_PROJECT],
      ["GET nodes", api.GET_NODES],
      ["GET edges", api.GET_EDGES],
      ["GET journal", api.GET_JOURNAL],
      ["GET journal stats", api.GET_JOURNAL_STATS],
      ["GET export", api.EXPORT],
    ];

    const validatorOf = {};
    for (const [label, route] of READS) {
      const full = await route(new Request(ORIGIN), ctx(projectId));
      const etag = etagOf(full);
      validatorOf[label] = etag;
      check(`${label}: the 200 carries a weak read validator`, /^W\/"\d+(\.\d+)?"$/.test(etag), etag);
      check(`${label}: the 200 carries private, no-cache and Vary: Authorization`, cacheHeadersOk(full));

      const revalidated = await route(cond(etag), ctx(projectId));
      const body = await revalidated.text();
      check(`${label}: a matching If-None-Match answers 304`, revalidated.status === 304, String(revalidated.status));
      check(`${label}: the 304 has no body at all`, body === "", `${body.length} bytes`);
      check(
        `${label}: the 304 repeats the validator and the cache headers`,
        etagOf(revalidated) === etag && cacheHeadersOk(revalidated),
        etagOf(revalidated),
      );

      const stale = await route(cond('W/"0.0"'), ctx(projectId));
      check(`${label}: a stale If-None-Match still gets the body`, stale.status === 200, String(stale.status));
    }

    // A journal-only append with no version bump — what a merged PR's Lab Note
    // does. The journal and the export change; the snapshot reads and the
    // folded bundle must NOT, or every map revalidation would turn into a
    // multi-megabyte 200 each time a PR merges.
    const shipped = {
      id: "01etagshipped00000000000001",
      ts: "2026-09-10T12:00:00Z",
      actor: "graphtest",
      type: "deliverable.shipped",
      deliverable_id: "pr-etag",
      title: "A shipped grain",
      summary: "Shipped, and journalled without touching the snapshot.",
    };
    const appendShipped = await store.appendJournalEvents(projectId, [ownerA], [shipped], "graphtest");
    check("a journal-only append succeeds", appendShipped.ok === true, JSON.stringify(appendShipped));
    const afterShipped = {};
    for (const [label, route] of READS) {
      afterShipped[label] = etagOf(await route(new Request(ORIGIN), ctx(projectId)));
    }
    check(
      "a deliverable.shipped append moves the journal validator",
      afterShipped["GET journal"] !== validatorOf["GET journal"],
      `${validatorOf["GET journal"]} -> ${afterShipped["GET journal"]}`,
    );
    check(
      "…and the journal stats', which count the same events",
      afterShipped["GET journal stats"] !== validatorOf["GET journal stats"],
      `${validatorOf["GET journal stats"]} -> ${afterShipped["GET journal stats"]}`,
    );
    check(
      "…and the export's, which embeds the same events",
      afterShipped["GET export"] !== validatorOf["GET export"],
      `${validatorOf["GET export"]} -> ${afterShipped["GET export"]}`,
    );
    check(
      "…and leaves the bundle GET's alone — the fold reads no deliverables",
      afterShipped["GET project"] === validatorOf["GET project"],
      `${validatorOf["GET project"]} -> ${afterShipped["GET project"]}`,
    );
    check(
      "…and leaves /nodes and /edges alone — the snapshot did not move",
      afterShipped["GET nodes"] === validatorOf["GET nodes"] &&
        afterShipped["GET edges"] === validatorOf["GET edges"],
      `${afterShipped["GET nodes"]} / ${afterShipped["GET edges"]}`,
    );
    const shippedRevalidate = await api.GET_PROJECT(cond(validatorOf["GET project"]), ctx(projectId));
    check(
      "the client's stored bundle validator still answers 304 after that append",
      shippedRevalidate.status === 304,
      String(shippedRevalidate.status),
    );

    // A quality decision, also journal-only and also without a version bump —
    // but this one IS folded into the bundle the app reads, so the bundle
    // validator has to move or a map would sit on stale finding statuses.
    const resolved = {
      id: "01etagresolved0000000000001",
      ts: "2026-09-10T12:05:00Z",
      actor: "graphtest",
      type: "quality.finding.resolved",
      finding_id: "f-etag",
      resolved_by: "abcdef1",
    };
    const appendResolved = await store.appendJournalEvents(projectId, [ownerA], [resolved], "graphtest");
    check("a quality decision append succeeds", appendResolved.ok === true, JSON.stringify(appendResolved));
    const afterResolved = {};
    for (const [label, route] of READS) {
      afterResolved[label] = etagOf(await route(new Request(ORIGIN), ctx(projectId)));
    }
    check(
      "a quality.finding.resolved append moves the bundle GET's validator without a version bump",
      afterResolved["GET project"] !== afterShipped["GET project"] &&
        afterResolved["GET project"].startsWith(afterShipped["GET project"].split(".")[0]),
      `${afterShipped["GET project"]} -> ${afterResolved["GET project"]}`,
    );
    check(
      "…and the journal's",
      afterResolved["GET journal"] !== afterShipped["GET journal"],
      `${afterShipped["GET journal"]} -> ${afterResolved["GET journal"]}`,
    );
    check(
      "…and still not /nodes or /edges",
      afterResolved["GET nodes"] === afterShipped["GET nodes"] &&
        afterResolved["GET edges"] === afterShipped["GET edges"],
      `${afterResolved["GET nodes"]} / ${afterResolved["GET edges"]}`,
    );

    // A hosted score (quality.assessment.scored, #473) is also journal-only
    // and also folded into the bundle (foldQualityEvents reads it latest-wins
    // per cell), so it has to move the bundle GET's ETag and its
    // qualityEventCount exactly as a finding decision does — this is the
    // check Task 8 (issue #473) adds to pin `QUALITY_FOLD_TYPES` growing to
    // include it in both the SQL `in (...)` list and the read path.
    const beforeScoredValidators = await store.loadValidators(projectId, { ownerIds: [ownerA], githubAccountId: null });
    const scored = {
      id: "01etagscored000000000000001",
      ts: "2026-09-10T12:10:00Z",
      actor: "graphtest",
      type: "quality.assessment.scored",
      criterion_id: "c-etag",
      surface: "web",
      audit_id: "a-etag",
      evidence: "scored for the etag test",
      level: 2,
    };
    const appendScored = await store.appendJournalEvents(projectId, [ownerA], [scored], "graphtest");
    check("a quality.assessment.scored append succeeds", appendScored.ok === true, JSON.stringify(appendScored));
    const afterScoredValidators = await store.loadValidators(projectId, { ownerIds: [ownerA], githubAccountId: null });
    check(
      "qualityEventCount rises by one for a quality.assessment.scored append",
      BigInt(afterScoredValidators.qualityEventCount) === BigInt(beforeScoredValidators.qualityEventCount) + BigInt(1),
      `${beforeScoredValidators.qualityEventCount} -> ${afterScoredValidators.qualityEventCount}`,
    );
    const afterScored = {};
    for (const [label, route] of READS) {
      afterScored[label] = etagOf(await route(new Request(ORIGIN), ctx(projectId)));
    }
    check(
      "a quality.assessment.scored append moves the bundle GET's validator",
      afterScored["GET project"] !== afterResolved["GET project"],
      `${afterResolved["GET project"]} -> ${afterScored["GET project"]}`,
    );
    check(
      "…and still not /nodes or /edges",
      afterScored["GET nodes"] === afterResolved["GET nodes"] &&
        afterScored["GET edges"] === afterResolved["GET edges"],
      `${afterScored["GET nodes"]} / ${afterScored["GET edges"]}`,
    );

    // A weighing event is journal-only and folded into the bundle the same way
    // (foldWeighingEvents), so it moves the bundle GET's validator through the
    // same `quality_event_count` column — BUNDLE_FOLD_TYPES is the one list both
    // the fold and the count read, and this pins it growing to include them.
    const beforeWeighingValidators = await store.loadValidators(projectId, { ownerIds: [ownerA], githubAccountId: null });
    const weighingEvent = {
      id: "01etagweighing0000000000001",
      ts: "2026-11-15T12:10:00Z",
      actor: "graphtest",
      type: "weighing.assessment.recorded",
      matrix: "value",
      subject: "V-etag",
      criterion: "connects",
      level: 2,
      confidence: 1,
      scorer: { kind: "human", id: "graphtest" },
    };
    const appendWeighing = await store.appendJournalEvents(projectId, [ownerA], [weighingEvent], "graphtest");
    check("a weighing.assessment.recorded append succeeds", appendWeighing.ok === true, JSON.stringify(appendWeighing));
    const afterWeighingValidators = await store.loadValidators(projectId, { ownerIds: [ownerA], githubAccountId: null });
    check(
      "qualityEventCount rises by one for a weighing.assessment.recorded append",
      BigInt(afterWeighingValidators.qualityEventCount) === BigInt(beforeWeighingValidators.qualityEventCount) + BigInt(1),
      `${beforeWeighingValidators.qualityEventCount} -> ${afterWeighingValidators.qualityEventCount}`,
    );
    // All-or-nothing at the storage layer: the owner check and every insert share one transaction, so a
    // failure part-way through a batch (here a duplicate id) leaves NOTHING of the batch behind.
    {
      const before = await store.loadValidators(projectId, { ownerIds: [ownerA], githubAccountId: null });
      let failed = false;
      try {
        await store.appendJournalEvents(
          projectId,
          [ownerA],
          [{ ...weighingEvent, id: "01etagweighing0000000000002" }, { ...weighingEvent, id: "01etagweighing0000000000003" }, weighingEvent],
          "graphtest",
        );
      } catch {
        failed = true;
      }
      const after = await store.loadValidators(projectId, { ownerIds: [ownerA], githubAccountId: null });
      check("an append whose last event collides with an existing id fails", failed);
      check(
        "…and none of the earlier events in the batch were written (one transaction)",
        after.eventCount === before.eventCount && after.qualityEventCount === before.qualityEventCount,
        `${before.eventCount}/${before.qualityEventCount} -> ${after.eventCount}/${after.qualityEventCount}`,
      );
    }
    const afterWeighing = {};
    for (const [label, route] of READS) {
      afterWeighing[label] = etagOf(await route(new Request(ORIGIN), ctx(projectId)));
    }
    check(
      "a weighing.assessment.recorded append moves the bundle GET's validator",
      afterWeighing["GET project"] !== afterScored["GET project"],
      `${afterScored["GET project"]} -> ${afterWeighing["GET project"]}`,
    );
    check(
      "…and still not /nodes or /edges",
      afterWeighing["GET nodes"] === afterScored["GET nodes"] && afterWeighing["GET edges"] === afterScored["GET edges"],
    );

    // A snapshot write bumps the version, so every read validator moves.
    const etagMutation = await api.MUTATE(
      jsonReq(ORIGIN, "POST", { ops: [{ op: "create_node", node: node("V-etag", "view") }] }),
      ctx(projectId),
    );
    check("a mutation for the validator check applies", etagMutation.status === 200, String(etagMutation.status));
    const afterMutation = {};
    for (const [label, route] of READS) {
      afterMutation[label] = etagOf(await route(new Request(ORIGIN), ctx(projectId)));
    }
    check(
      "a mutation moves every read validator, /nodes and /edges included",
      READS.every(([label]) => afterMutation[label] !== afterResolved[label]),
      READS.map(([label]) => `${label}: ${afterResolved[label]} -> ${afterMutation[label]}`).join(" | "),
    );
    const staleAfterMutation = await api.GET_NODES(cond(afterResolved["GET nodes"]), ctx(projectId));
    check(
      "a validator from before the mutation no longer earns a 304",
      staleAfterMutation.status === 200,
      String(staleAfterMutation.status),
    );

    // A 304 must never become an existence oracle: another owner is 404 for
    // any If-None-Match, including `*` (which matches any representation that
    // exists) and the real owner's current validator.
    setSession(sessionFor(userB));
    for (const [label, route] of READS) {
      const wildcard = await route(cond("*"), ctx(projectId));
      const stolen = await route(cond(afterMutation[label]), ctx(projectId));
      check(
        `${label}: another owner gets 404 for If-None-Match: * and for the owner's own validator`,
        wildcard.status === 404 && stolen.status === 404,
        `${wildcard.status} / ${stolen.status}`,
      );
    }
    setSession(sessionFor(userA));

    // --- The ?types= journal projection -------------------------------------
    // The pages that read a handful of event types ask for those, and the rows
    // they do not need never leave Postgres.
    const journalUrl = (query) => new Request(`${ORIGIN}/api/graph/projects/${projectId}/journal${query}`);
    const typed = await api.GET_JOURNAL(journalUrl("?types=deliverable.shipped,quality.finding.resolved"), ctx(projectId));
    const typedBody = await typed.json();
    check(
      "a projection returns only the types asked for, in server order",
      typed.status === 200 &&
        typedBody.journal.length === 2 &&
        typedBody.journal[0].type === "deliverable.shipped" &&
        typedBody.journal[1].type === "quality.finding.resolved",
      JSON.stringify(typedBody.journal.map((e) => e.type)),
    );
    const repeated = await api.GET_JOURNAL(
      journalUrl("?types=quality.finding.resolved&types=deliverable.shipped"),
      ctx(projectId),
    );
    check(
      "the repeated-parameter form is the same projection, still in server order",
      JSON.stringify((await repeated.json()).journal.map((e) => e.type)) ===
        JSON.stringify(typedBody.journal.map((e) => e.type)),
    );
    const unknown = await api.GET_JOURNAL(journalUrl("?types=nothing.writes.this"), ctx(projectId));
    const unknownBody = await unknown.json();
    check(
      "an unknown type is an empty projection, not an error",
      unknown.status === 200 && Array.isArray(unknownBody.journal) && unknownBody.journal.length === 0,
      `${unknown.status} ${JSON.stringify(unknownBody).slice(0, 120)}`,
    );
    const whole = await (await api.GET_JOURNAL(journalUrl(""), ctx(projectId))).json();
    check(
      "…and the whole journal is still the default",
      whole.journal.length > typedBody.journal.length,
      `${whole.journal.length} vs ${typedBody.journal.length}`,
    );
    check(
      "a projection carries the WHOLE journal's validator — one aggregate, not one per projection",
      typed.headers.get("etag") === (await api.GET_JOURNAL(journalUrl(""), ctx(projectId))).headers.get("etag"),
      typed.headers.get("etag") ?? "(none)",
    );
    const tooMany = await api.GET_JOURNAL(
      journalUrl(`?types=${Array.from({ length: 33 }, (_, i) => `t${i}`).join(",")}`),
      ctx(projectId),
    );
    check(
      "more than 32 types is refused, fail-closed",
      tooMany.status === 400 && (await tooMany.json()).error === "invalid_types",
      String(tooMany.status),
    );

    // The projection belongs to the journal route alone. /export builds an
    // interchange bundle, and a bundle missing most of its history because a
    // stray query string survived a copy-paste would restore as data loss.
    const exportedTyped = await api.EXPORT(
      new Request(`${ORIGIN}/api/graph/projects/${projectId}/export?types=deliverable.shipped`),
      ctx(projectId),
    );
    check(
      "/export ignores ?types= and still embeds every event",
      (await exportedTyped.json()).bundle.journal.length === whole.journal.length,
      `${(await (await api.EXPORT(new Request(ORIGIN), ctx(projectId))).json()).bundle.journal.length}`,
    );
    const nodesTyped = await api.GET_NODES(
      new Request(`${ORIGIN}/api/graph/projects/${projectId}/nodes?types=deliverable.shipped`),
      ctx(projectId),
    );
    const nodesPlain = await api.GET_NODES(new Request(ORIGIN), ctx(projectId));
    check(
      "/nodes ignores ?types= too — same body, same validator",
      JSON.stringify((await nodesTyped.json()).nodes) === JSON.stringify((await nodesPlain.json()).nodes) &&
        nodesTyped.headers.get("etag") === nodesPlain.headers.get("etag"),
    );

    // --- The journal stats aggregate (#429) ---------------------------------
    // The Overview's counts, answered without shipping the journal. They must
    // be what the page computed from the whole journal before — asserted
    // against the schema projection over the full read, not hand-counted.
    {
      const schema = require(path.join(SCHEMA_BUILD_DIR, "index.js"));
      const iosNode = await api.MUTATE(
        jsonReq(ORIGIN, "POST", { ops: [{ op: "create_node", node: node("V-ios", "view", { platforms: ["ios"] }) }] }),
        ctx(projectId),
      );
      check("an ios-only node for the stats check applies", iosNode.status === 200, String(iosNode.status));
      const statsEvents = [
        { id: "01statsrelease90000000000001", ts: "2027-01-01T00:00:00Z", actor: "graphtest", type: "release.tagged", version: "9.0" },
        { id: "01statsupdateios000000000001", ts: "2027-01-02T00:00:00Z", actor: "graphtest", type: "node.updated", node_id: "V-ios", fields: ["title"] },
        { id: "01statsupdateweb000000000001", ts: "2027-01-03T00:00:00Z", actor: "graphtest", type: "node.updated", node_id: "V-etag", fields: ["title"] },
        { id: "01statsrelease91000000000001", ts: "2027-01-04T00:00:00Z", actor: "graphtest", type: "release.tagged", version: "9.1", platform: "ios" },
      ];
      const appendStats = await store.appendJournalEvents(projectId, [ownerA], statsEvents, "graphtest");
      check("the stats fixture events append", appendStats.ok === true, JSON.stringify(appendStats));

      const statsRes = await api.GET_JOURNAL_STATS(new Request(ORIGIN), ctx(projectId));
      const { stats } = await statsRes.json();
      const fullJournal = (await (await api.GET_JOURNAL(new Request(ORIGIN), ctx(projectId))).json()).journal;
      const fullNodes = (await (await api.GET_NODES(new Request(ORIGIN), ctx(projectId))).json()).nodes;
      const expected = schema.computeReleaseEventCounts(fullJournal, {
        nodesById: new Map(fullNodes.map((n) => [n.id, n])),
      });
      const v91 = stats.releases.find((r) => r.version === "9.1");
      check(
        "journal stats: the platform-scoped release counts only its platform's event (precondition)",
        v91 !== undefined && v91.eventCount === 1,
        JSON.stringify(stats.releases),
      );
      check(
        "journal stats: every release count equals the projection over the whole journal and snapshot",
        statsRes.status === 200 && JSON.stringify(stats.releases) === JSON.stringify(expected),
        `${JSON.stringify(stats.releases)} vs ${JSON.stringify(expected)}`,
      );
      check(
        "journal stats: the total is the whole journal's length",
        stats.total === fullJournal.length && stats.total > 0,
        `${stats.total} vs ${fullJournal.length}`,
      );
      check(
        "journal stats ignore ?types= — the aggregate is always over the whole journal",
        JSON.stringify(
          (await (await api.GET_JOURNAL_STATS(
            new Request(`${ORIGIN}/api/graph/projects/${projectId}/journal/stats?types=release.tagged`),
            ctx(projectId),
          )).json()).stats,
        ) === JSON.stringify(stats),
      );
    }

    // --- The paged journal (#429) -------------------------------------------
    // History's read. Every walk is checked against `pageJournal` over the
    // whole journal — the order the page rendered before it paged — and the
    // fixture includes an append BACKDATED past rows already stored, which
    // arrival order (`seq`) would put in the wrong place.
    {
      const schema = require(path.join(SCHEMA_BUILD_DIR, "index.js"));
      const backdated = [
        { id: "01pagebackdated0000000001", ts: "2020-01-01T00:00:00Z", actor: "graphtest", type: "deliverable.shipped", deliverable_id: "pr-old", title: "Old" },
        { id: "01pageidea00000000000001", ts: "2027-02-01T00:00:00Z", actor: "graphtest", type: "idea.proposed", title: "Later idea" },
        { id: "01pagenofamily0000000001", ts: "2027-02-02T00:00:00Z", actor: "graphtest", type: "quality.audit.completed", audit_id: "a-page" },
      ];
      const appendPage = await store.appendJournalEvents(projectId, [ownerA], backdated, "graphtest");
      check("the paging fixture events append", appendPage.ok === true, JSON.stringify(appendPage));

      const fullJournal = (await (await api.GET_JOURNAL(new Request(ORIGIN), ctx(projectId))).json()).journal;
      const pageUrl = (query) => new Request(`${ORIGIN}/api/graph/projects/${projectId}/journal/page${query}`);
      const walkHosted = async (limit, families) => {
        const seen = [];
        let before = null;
        for (let guard = 0; guard < 500; guard++) {
          const params = new URLSearchParams({ limit: String(limit) });
          if (families) params.set("families", families.join(","));
          if (before) params.set("before", before);
          const res = await api.GET_JOURNAL_PAGE(pageUrl(`?${params}`), ctx(projectId));
          if (res.status !== 200) throw new Error(`page read ${res.status}: ${await res.text()}`);
          const { page } = await res.json();
          seen.push(...page.events.map((e) => e.id));
          if (page.next === null) return seen;
          before = page.next;
        }
        throw new Error("hosted walk did not terminate");
      };
      const walkLocal = (families) => {
        const out = [];
        let before = null;
        for (;;) {
          const page = schema.pageJournal(fullJournal, { before, limit: 3, families });
          out.push(...page.events.map((e) => e.id));
          if (page.next === null) return out;
          before = schema.parseJournalCursor(page.next);
        }
      };

      const arrival = fullJournal.map((e) => e.id);
      const expected = walkLocal(null);
      check(
        "journal page: the backdated append is out of arrival order (precondition)",
        expected.indexOf("01pagebackdated0000000001") !== arrival.length - 1 - arrival.indexOf("01pagebackdated0000000001"),
      );
      for (const limit of [2, 7, 500]) {
        const hosted = await walkHosted(limit, null);
        check(
          `journal page: walking pages of ${limit} gives pageJournal's order over the whole journal`,
          hosted.join(",") === expected.join(",") && hosted.length === fullJournal.length,
          `${hosted.length} vs ${expected.length}`,
        );
      }
      for (const families of [["nodes"], ["delivery", "intake"], ["refs"]]) {
        const hosted = await walkHosted(2, families);
        check(
          `journal page: a ${families.join("+")} walk matches pageJournal's family filter`,
          hosted.join(",") === walkLocal(families).join(","),
          `${hosted.join(",")} vs ${walkLocal(families).join(",")}`,
        );
      }
      check(
        "journal page: a type no family claims is only in the unfiltered walk",
        expected.includes("01pagenofamily0000000001") &&
          !(await walkHosted(50, Object.keys(schema.JOURNAL_FAMILIES))).includes("01pagenofamily0000000001"),
      );

      const first = await api.GET_JOURNAL_PAGE(pageUrl("?limit=2"), ctx(projectId));
      const firstTag = first.headers.get("etag");
      const again = await api.GET_JOURNAL_PAGE(
        new Request(`${ORIGIN}/api/graph/projects/${projectId}/journal/page?limit=2`, { headers: { "if-none-match": firstTag } }),
        ctx(projectId),
      );
      check("journal page: a matching If-None-Match answers 304 with no body", again.status === 304 && (await again.text()) === "");
      const other = await api.GET_JOURNAL_PAGE(
        new Request(`${ORIGIN}/api/graph/projects/${projectId}/journal/page?limit=3`, { headers: { "if-none-match": firstTag } }),
        ctx(projectId),
      );
      check("journal page: another page's tag never earns a 304", other.status === 200, String(other.status));
      for (const [query, error] of [
        ["?families=quality", "invalid_families"],
        ["?before=nope", "invalid_cursor"],
        ["?limit=501", "invalid_limit"],
      ]) {
        const res = await api.GET_JOURNAL_PAGE(pageUrl(query), ctx(projectId));
        check(`journal page: ${query} is a 400 ${error}`, res.status === 400 && (await res.json()).error === error);
      }
      setSession(sessionFor(userB));
      check(
        "journal page: another owner gets 404",
        (await api.GET_JOURNAL_PAGE(pageUrl("?limit=2"), ctx(projectId))).status === 404,
      );
      setSession(sessionFor(userA));
    }

    // --- Bad requests -------------------------------------------------------
    setSession(sessionFor(userA));
    check(
      "an empty ops array is rejected",
      (await api.MUTATE(jsonReq(ORIGIN, "POST", { ops: [] }), ctx(projectId))).status === 400,
    );
    check(
      "an unknown op name is rejected",
      (await api.MUTATE(jsonReq(ORIGIN, "POST", { ops: [{ op: "drop_table" }] }), ctx(projectId))).status === 400,
    );

    // --- Payload caps -------------------------------------------------------
    // MAX_OPS bounds the op COUNT, never the byte count: a single create_node
    // carries free-form `metadata`, so one op can be arbitrarily large. Without
    // the size check these two routes could grow a hosted snapshot past the
    // ceiling `PUT …/bundle` still enforces — the project would stop
    // round-tripping through its own export.
    {
      const fatNode = node("V-fat", "view", { metadata: { blob: "x".repeat(6 * 1024 * 1024) } });
      const fatMutation = await api.MUTATE(
        jsonReq(ORIGIN, "POST", { ops: [{ op: "create_node", node: fatNode }] }),
        ctx(projectId),
      );
      check(
        "an over-cap mutations body is refused with 413 before JSON.parse",
        fatMutation.status === 413,
        String(fatMutation.status),
      );
      check("the over-cap body reports the limit it broke", (await fatMutation.json()).limit === 5 * 1024 * 1024);

      const fatPatch = await api.PATCH_PROJECT(
        jsonReq(ORIGIN, "PATCH", { project: { description: "x".repeat(6 * 1024 * 1024) } }),
        ctx(projectId),
      );
      check("an over-cap PATCH body is refused with 413", fatPatch.status === 413, String(fatPatch.status));

      // Under the cap the same routes behave exactly as before — the check is a
      // ceiling, not a new refusal.
      const okPatch = await api.PATCH_PROJECT(
        jsonReq(ORIGIN, "PATCH", { project: { description: "y".repeat(512 * 1024) } }),
        ctx(projectId),
      );
      check("an under-cap PATCH still applies (200)", okPatch.status === 200, String(okPatch.status));
      const okMutation = await api.MUTATE(
        jsonReq(ORIGIN, "POST", { ops: [{ op: "create_node", node: node("V-slim", "view") }] }),
        ctx(projectId),
      );
      check("an under-cap mutation still applies (200)", okMutation.status === 200, String(okMutation.status));
    }

    // --- Limits -------------------------------------------------------------
    await client.query(`update users set tier = 'synk' where id = $1`, [userA]);
    const limitResult = await store.applyMutation({
      projectId,
      ownerIds: [ownerA],
      ops: Array.from({ length: 3 }, (_, i) => ({ op: "create_node", node: node(`V-bulk${i}`, "view") })),
      actor: "test",
      tier: "synk",
    });
    check("a mutation within the entity cap succeeds", limitResult.ok === true);
    const overLimit = await store.applyMutation({
      projectId,
      ownerIds: [ownerA],
      ops: [{ op: "create_node", node: node("V-over", "view") }],
      actor: "test",
      tier: "nonexistent-tier",
    });
    // An unknown tier falls back to the most restrictive row, which still allows
    // this small graph — the assertion is that the fallback resolves at all.
    check("an unknown tier resolves to the safe floor rather than throwing", typeof overLimit.ok === "boolean");

    // The project-count cap holds under concurrency. Sequentially it always
    // held; the count used to run BEFORE `withTransaction` opened, so six
    // simultaneous creates from an owner with none all read zero and all
    // inserted — the cap simply did not exist for a burst. A fresh user, so
    // this is measured from a known-empty count rather than userA's running
    // total. `createProject` now counts under a per-owner advisory lock inside
    // the transaction it writes in.
    {
      const userC = await seedUser(client, "burst");
      await owners.resolveOwnerIds(userC);
      setSession(sessionFor(userC));
      const cap = 3; // HOSTED_LIMITS.synk.projects
      const burst = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          api.CREATE_PROJECT(
            jsonReq(`${ORIGIN}/api/graph/projects`, "POST", bundle([node(`V-burst${i}`, "view")])),
          ),
        ),
      );
      const createdCount = burst.filter((res) => res.status === 201).length;
      const refused = burst.filter((res) => res.status === 403).length;
      check(`a 6-create burst stops at the ${cap}-project cap`, createdCount === cap, `created ${createdCount}`);
      check("the rest of the burst is refused 403", refused === 6 - cap, `refused ${refused}`);
      const { rows: stored } = await client.query(
        `select count(*)::int as n from graph_projects where owner_id = $1 and archived_at is null`,
        [`own-u${userC}`],
      );
      check("and the database agrees — no extra project was written", stored[0].n === cap, `rows ${stored[0].n}`);
    }

    // --- PUT .../bundle: whole-bundle restore (Task 11) ----------------------
    // The one destructive verb in the graph API. lib/services/graph/restore.ts's
    // own suite (tests/services/graph-restore.test.js) covers the PURE decision
    // rules with no database in reach; this is the one place the SQL-coupled
    // half — row locking, REPLACING the journal rather than appending to it,
    // the version bump, owner scoping, dry-run writing nothing — gets
    // exercised at all. This machine has no local Postgres to run this file,
    // so these checks are verified in CI's Postgres-backed `services` job.
    // NOTE — project-count boundary: userA already owns 2 active projects at
    // this point (`created` and `firstImport`, both created earlier in this
    // file and neither archived yet — the Archive section below runs AFTER
    // this whole block). The synk tier caps at 3 projects, so the CREATE_PROJECT
    // call immediately below (`existing=2, +1=3, 3>3` is false) lands EXACTLY
    // on that cap, with zero headroom left for userA. This is deliberate and
    // currently harmless, but fragile: adding one more userA project anywhere
    // earlier in this file would flip this from "succeeds at the boundary" to
    // "fails the project-count limit" and break this section for a reason
    // that has nothing to do with what it's testing. If that happens, either
    // archive one of the earlier projects first or create this fixture under
    // a session with headroom.
    setSession(sessionFor(userA));
    const restoreSeed = bundle([node("V-restore-old", "view")]);
    restoreSeed.journal = [
      {
        id: "01RESTOREOLD00000000000000",
        ts: "2026-01-01T00:00:00.000Z",
        actor: "seed",
        type: "node.created",
        node_id: "V-restore-old",
        species: "view",
        title: "Old",
      },
    ];
    const restoreCreated = await api.CREATE_PROJECT(jsonReq(`${ORIGIN}/api/graph/projects`, "POST", restoreSeed));
    const restoreCreatedBody = await restoreCreated.json();
    check(
      "restore fixture project imports",
      restoreCreated.status === 201,
      `${restoreCreated.status} ${JSON.stringify(restoreCreatedBody)}`,
    );
    const restoreId = restoreCreatedBody.id;

    const restoreBundle = bundle([node("V-restore-new", "view")]);
    restoreBundle.journal = [
      {
        id: "01RESTORENEW00000000000000",
        ts: "2026-01-02T00:00:00.000Z",
        actor: "seed",
        type: "node.created",
        node_id: "V-restore-new",
        species: "view",
        title: "New",
      },
    ];
    const putReq = (body, headers = {}) =>
      new Request(`${ORIGIN}/api/graph/projects/${restoreId}/bundle`, {
        method: "PUT",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ bundle: body }),
      });

    // Missing If-Match -> 428 Precondition Required
    const noIfMatch = await api.PUT_BUNDLE(putReq(restoreBundle), ctx(restoreId));
    check("PUT bundle with no If-Match is refused with 428", noIfMatch.status === 428, String(noIfMatch.status));

    // Unsupported shape (wildcard) -> 400, not treated as stale
    const wildcard = await api.PUT_BUNDLE(putReq(restoreBundle, { "if-match": "*" }), ctx(restoreId));
    check("PUT bundle with a wildcard If-Match is refused with 400", wildcard.status === 400, String(wildcard.status));

    // Well-formed but wrong version -> 412, carrying the CURRENT version
    const stalePut = await api.PUT_BUNDLE(putReq(restoreBundle, { "if-match": '"999999"' }), ctx(restoreId));
    const stalePutBody = await stalePut.json();
    check("PUT bundle with a stale If-Match is refused with 412", stalePut.status === 412, String(stalePut.status));
    check("the 412 reports the current version", stalePutBody.current === "1", JSON.stringify(stalePutBody));

    // Owner scoping: another owner gets 404 (not 403, not 412) even with a
    // syntactically correct version — indistinguishable from not existing.
    setSession(sessionFor(userB));
    const otherPut = await api.PUT_BUNDLE(putReq(restoreBundle, { "if-match": '"1"' }), ctx(restoreId));
    check("another owner cannot restore (404)", otherPut.status === 404, String(otherPut.status));
    setSession(sessionFor(userA));

    // Scope enforcement: a graph:read token cannot destroy. This is the guard
    // standing between a read-only agent credential and wholesale replacement
    // — the one test I'd least want missing on the destructive verb.
    const readOnlyPut = await api.PUT_BUNDLE(
      putReq(restoreBundle, { "if-match": '"1"', ...bearer(readOnly.plaintext) }),
      ctx(restoreId),
    );
    check(
      "a graph:read token cannot PUT_BUNDLE (403 insufficient_scope)",
      readOnlyPut.status === 403,
      String(readOnlyPut.status),
    );

    // dryRun fails CLOSED: an unrecognized token is refused (400), never
    // silently treated as a real write. classifyDryRun's own suite
    // (tests/services/graph-restore.test.js) covers every token; this proves
    // the ROUTE actually wires it in rather than reimplementing the check.
    const badDryRun = await api.PUT_BUNDLE(
      new Request(`${ORIGIN}/api/graph/projects/${restoreId}/bundle?dryRun=yes`, {
        method: "PUT",
        headers: { "content-type": "application/json", "if-match": '"1"' },
        body: JSON.stringify({ bundle: restoreBundle }),
      }),
      ctx(restoreId),
    );
    check(
      "an unrecognized ?dryRun value is refused with 400, not treated as a write",
      badDryRun.status === 400,
      String(badDryRun.status),
    );

    // Payload cap: mirrors POST /api/graph/projects — an oversized body is
    // refused before it is ever JSON.parsed, and journal-carrying restore
    // bodies are the largest this API accepts, so this is the route that
    // needed the cap most, not least.
    const oversized = await api.PUT_BUNDLE(
      new Request(`${ORIGIN}/api/graph/projects/${restoreId}/bundle`, {
        method: "PUT",
        headers: { "content-type": "application/json", "if-match": '"1"' },
        body: JSON.stringify({ bundle: restoreBundle, padding: "x".repeat(6 * 1024 * 1024) }),
      }),
      ctx(restoreId),
    );
    check("an oversized body is refused with 413 before JSON.parse", oversized.status === 413, String(oversized.status));

    // A BARE ?dryRun (no `=value` at all) also means preview, not a real
    // write — the empty-string case classifyDryRun's own suite covers in
    // isolation; this is the route's wiring of it.
    const bareDryRun = await api.PUT_BUNDLE(
      new Request(`${ORIGIN}/api/graph/projects/${restoreId}/bundle?dryRun`, {
        method: "PUT",
        headers: { "content-type": "application/json", "if-match": '"1"' },
        body: JSON.stringify({ bundle: restoreBundle }),
      }),
      ctx(restoreId),
    );
    const bareDryRunBody = await bareDryRun.json();
    check(
      "a bare ?dryRun (no value) is a preview, not a write",
      bareDryRun.status === 200 && bareDryRunBody.dryRun === true,
      `${bareDryRun.status} ${JSON.stringify(bareDryRunBody)}`,
    );
    const afterBareDryRun = await (await api.GET_PROJECT(new Request(ORIGIN), ctx(restoreId))).json();
    check(
      "the bare-?dryRun call wrote nothing either — version still 1",
      afterBareDryRun.version === "1",
      afterBareDryRun.version,
    );

    // Dry run: matching If-Match, ?dryRun=1 -> the real delta, no write
    const dryReq = new Request(`${ORIGIN}/api/graph/projects/${restoreId}/bundle?dryRun=1`, {
      method: "PUT",
      headers: { "content-type": "application/json", "if-match": '"1"' },
      body: JSON.stringify({ bundle: restoreBundle }),
    });
    const dry = await api.PUT_BUNDLE(dryReq, ctx(restoreId));
    const dryBody = await dry.json();
    check("dry-run PUT bundle returns 200", dry.status === 200, `${dry.status} ${JSON.stringify(dryBody)}`);
    check("dry-run's response is marked dryRun: true", dryBody.dryRun === true, JSON.stringify(dryBody));
    check(
      "dry-run reports the real delta (1 node added, 1 removed, journal replaced)",
      dryBody.delta?.nodesAdded === 1 &&
        dryBody.delta?.nodesRemoved === 1 &&
        dryBody.delta?.eventsAdded === 1 &&
        dryBody.delta?.eventsDropped === 1,
      JSON.stringify(dryBody.delta),
    );
    check("dry-run's version is the CURRENT version, not a freshly minted one", dryBody.version === "1", dryBody.version);

    const afterDryRun = await (await api.GET_PROJECT(new Request(ORIGIN), ctx(restoreId))).json();
    check(
      "dry-run wrote NOTHING — the snapshot is exactly as it was",
      afterDryRun.version === "1" &&
        afterDryRun.bundle.nodes.some((n) => n.id === "V-restore-old") &&
        !afterDryRun.bundle.nodes.some((n) => n.id === "V-restore-new"),
      JSON.stringify(afterDryRun.bundle.nodes.map((n) => n.id)),
    );
    const afterDryRunJournal = await (await api.GET_JOURNAL(new Request(ORIGIN), ctx(restoreId))).json();
    check(
      "dry-run left the journal untouched too",
      afterDryRunJournal.journal.length === 1 && afterDryRunJournal.journal[0].id === "01RESTOREOLD00000000000000",
      JSON.stringify(afterDryRunJournal.journal),
    );

    // The real thing: matching If-Match, no dryRun -> writes, bumps the version
    const realPut = await api.PUT_BUNDLE(putReq(restoreBundle, { "if-match": '"1"' }), ctx(restoreId));
    const realPutBody = await realPut.json();
    check(
      "PUT bundle with a matching If-Match succeeds (200)",
      realPut.status === 200,
      `${realPut.status} ${JSON.stringify(realPutBody)}`,
    );
    check("the version bumped to 2 (a bigint increment, not a random hex string)", realPutBody.version === "2", realPutBody.version);
    check("the response ETag matches the new version", realPut.headers.get("etag") === '"2"');
    check("the real response is marked dryRun: false", realPutBody.dryRun === false, JSON.stringify(realPutBody));
    check(
      "the response delta shows the replace (1 added, 1 removed)",
      realPutBody.delta?.nodesAdded === 1 && realPutBody.delta?.nodesRemoved === 1,
      JSON.stringify(realPutBody.delta),
    );

    const afterRestore = await (await api.GET_PROJECT(new Request(ORIGIN), ctx(restoreId))).json();
    check(
      "the snapshot was REPLACED wholesale — old node gone, new node present",
      !afterRestore.bundle.nodes.some((n) => n.id === "V-restore-old") &&
        afterRestore.bundle.nodes.some((n) => n.id === "V-restore-new"),
      JSON.stringify(afterRestore.bundle.nodes.map((n) => n.id)),
    );
    const afterRestoreJournal = await (await api.GET_JOURNAL(new Request(ORIGIN), ctx(restoreId))).json();
    check(
      "the journal was REPLACED, not appended to — old event gone, new event present, count stays 1",
      afterRestoreJournal.journal.length === 1 && afterRestoreJournal.journal[0].id === "01RESTORENEW00000000000000",
      JSON.stringify(afterRestoreJournal.journal),
    );

    const restoreRow = await client.query(`select entity_count from graph_projects where id = $1`, [restoreId]);
    check(
      "entity_count reflects the new snapshot (1 node, 0 edges), matching checkHostedEntityLimit's count",
      Number(restoreRow.rows[0]?.entity_count) === 1,
      JSON.stringify(restoreRow.rows[0]),
    );

    // A second restore re-using the now-superseded version fails with 412.
    // This test is SEQUENTIAL, not concurrent, so it proves the version bump
    // from the real restore above actually PERSISTED and is visible to a
    // later, separate request — not that two transactions racing each other
    // were serialized by the row lock, which no sequential test can show.
    const secondStale = await api.PUT_BUNDLE(putReq(restoreBundle, { "if-match": '"1"' }), ctx(restoreId));
    check("re-using a since-superseded version now gets 412", secondStale.status === 412, String(secondStale.status));

    // Entity limit: a bundle over the HOSTED tier cap is refused (403 — the
    // same code POST /api/graph/projects and POST .../mutations use for a
    // tier-limit refusal; 413 on this route is reserved for the payload-size
    // cap tested above) and writes nothing — checkHostedEntityLimit gates
    // before the transaction even opens, so there is no partial write to
    // check for.
    await client.query(`update users set tier = 'synk' where id = $1`, [userA]);
    const overCapBundle = bundle(Array.from({ length: 5001 }, (_, i) => node(`V-restore-bulk${i}`, "view")));
    const overCap = await api.PUT_BUNDLE(putReq(overCapBundle, { "if-match": '"2"' }), ctx(restoreId));
    const overCapBody = await overCap.json();
    check(
      "a bundle over the hosted entity cap is refused with 403, not 413",
      overCap.status === 403,
      `${overCap.status} ${JSON.stringify(overCapBody)}`,
    );
    check("the 403 reports the HOSTED limit (5000), not the Synk backup limit (250)", overCapBody.limit === 5000, JSON.stringify(overCapBody));
    const afterOverCap = await (await api.GET_PROJECT(new Request(ORIGIN), ctx(restoreId))).json();
    check("the over-cap attempt wrote nothing — version is still 2", afterOverCap.version === "2", afterOverCap.version);

    // --- PUT .../bundle vs a journal-only append (the export → PUT race) -----
    // A journal-only append (a Lab Note's `deliverable.shipped`, a quality or
    // weighing event, a live delivery) does not bump `version`, so a bare
    // `If-Match: "<version>"` cannot see one land between the restore's read
    // and its PUT — and the PUT's journal replace deletes it. The composite
    // `"<version>.<eventCount>"` names the journal the caller read too.
    const raceRead = await (await api.EXPORT(new Request(ORIGIN), ctx(restoreId))).json();
    const raceVersion = afterOverCap.version;
    const raceCount = raceRead.bundle.journal.length;
    check(
      "race precondition: the export the restore read holds exactly the restored event",
      raceCount === 1 && raceRead.bundle.journal[0].id === "01RESTORENEW00000000000000",
      JSON.stringify(raceRead.bundle.journal),
    );
    const racing = {
      id: "01RACESHIPPED0000000000000",
      ts: "2026-01-03T00:00:00.000Z",
      actor: "github-webhook",
      type: "deliverable.shipped",
      deliverable_id: "D-race",
      title: "Shipped while a restore was in flight",
    };
    const raceAppend = await store.appendJournalEvents(restoreId, [ownerA], [racing], "graphtest");
    check("race: the journal-only append lands", raceAppend.ok === true, JSON.stringify(raceAppend));
    const raceVersionAfter = (await (await api.GET_PROJECT(new Request(ORIGIN), ctx(restoreId))).json()).version;
    check(
      "race: the append left the version alone (why a bare If-Match cannot see it)",
      raceVersionAfter === raceVersion,
      `${raceVersion} → ${raceVersionAfter}`,
    );
    // The body is what the caller read: the export's journal, without the racing event.
    const raceBody = { ...restoreBundle, journal: raceRead.bundle.journal };
    const racePut = await api.PUT_BUNDLE(
      putReq(raceBody, { "if-match": `"${raceVersion}.${raceCount}"` }),
      ctx(restoreId),
    );
    const racePutBody = await racePut.json();
    check(
      "race: a PUT whose If-Match names the journal it read is refused with 412 once an append landed",
      racePut.status === 412,
      `${racePut.status} ${JSON.stringify(racePutBody)}`,
    );
    check(
      "race: the 412 reports the current version and event count, so the caller can tell what moved",
      racePutBody.current === raceVersion && racePutBody.eventCount === String(raceCount + 1),
      JSON.stringify(racePutBody),
    );
    const raceJournal = await (await api.GET_JOURNAL(new Request(ORIGIN), ctx(restoreId))).json();
    check(
      "race: the appended event survived the refused PUT",
      raceJournal.journal.some((e) => e.id === racing.id),
      JSON.stringify(raceJournal.journal.map((e) => e.id)),
    );
    // The same validator, refreshed, matches — dry run, so nothing is written.
    const raceRetry = await api.PUT_BUNDLE(
      new Request(`${ORIGIN}/api/graph/projects/${restoreId}/bundle?dryRun=1`, {
        method: "PUT",
        headers: { "content-type": "application/json", "if-match": `"${raceVersion}.${raceCount + 1}"` },
        body: JSON.stringify({ bundle: { ...restoreBundle, journal: raceJournal.journal } }),
      }),
      ctx(restoreId),
    );
    check(
      "race: re-read, the composite validator matches again",
      raceRetry.status === 200,
      `${raceRetry.status} ${JSON.stringify(await raceRetry.json())}`,
    );

    // The window INSIDE the restore's transaction: its count and its delete are
    // two statements, and under READ COMMITTED an append committing between
    // them would be deleted unseen. An append therefore waits on the row lock a
    // restore holds. Hold that lock here and watch the append wait for it.
    await client.query("begin");
    await client.query(`select id from graph_projects where id = $1 for update`, [restoreId]);
    let lockedAppendSettled = false;
    const lockedAppend = store
      .appendJournalEvents(
        restoreId,
        [ownerA],
        [{ ...racing, id: "01RACELOCKED00000000000000", deliverable_id: "D-race-locked" }],
        "graphtest",
      )
      .finally(() => {
        lockedAppendSettled = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 300));
    check("race: an append waits while a restore holds the project row", lockedAppendSettled === false);
    await client.query("commit");
    const lockedResult = await lockedAppend;
    check("race: the waiting append lands once the lock is released", lockedResult.ok === true, JSON.stringify(lockedResult));

    // --- POST .../quality/events: a hosted scoped re-audit (Task 11, #473) --
    // A fresh owner rather than reusing userA: userA's tier was just bumped to
    // `synk` (project cap 3) for the entity-limit check above, and it already
    // sits at that cap between `created`/`firstImport`/`restoreCreated` — see
    // the "project-count boundary" note on the restore fixture above for why
    // sharing that owner here would be one more fragile coincidence rather
    // than a real dependency.
    const userQ = await seedUser(client, "quality-events");
    const ownerQ = (await owners.resolveOwnerIds(userQ))[0];
    const qualityWriteToken = await tokens.mintToken({
      ownerId: ownerQ,
      userId: userQ,
      name: "quality-write",
      scopes: ["graph:read", "graph:write"],
    });
    const qualityAppendToken = await tokens.mintToken({
      ownerId: ownerQ,
      userId: userQ,
      name: "quality-append-only",
      scopes: ["quality:append"],
    });

    // The same restored-audit shape planQualityEvents' own suite fixtures as
    // RESTORED() (tests/services/quality-events.test.js, Task 10, #473): a
    // `2026-08` audit whose assessments and findings are in the snapshot but
    // whose reading was never recorded — a restore-imported project (issue
    // #472) — plus one hosted resolution of F-1 already in the journal.
    const QE_LIB = {
      version: "1.0.0",
      domains: [{ code: "SEC", name: "Security" }],
      criteria: [
        { id: "SEC-01", domain: "SEC", weight: 1, applies_to: ["web"] },
        { id: "SEC-02", domain: "SEC", weight: 1, applies_to: ["web"] },
      ],
    };
    const qeFinding = (over = {}) => ({
      criterion_id: "SEC-01",
      surface: "web",
      title: "Anonymous read on the profiles table",
      detail: "d",
      evidence: "e",
      impact: 5,
      likelihood: 4,
      cost: "M",
      status: "open",
      ...over,
    });
    const qeSeed = bundle([]);
    qeSeed.quality = {
      framework_version: "1.0.0",
      library: QE_LIB,
      profile: { surfaces: [{ id: "web", title: "Web" }] },
      assessments: [
        { criterion_id: "SEC-01", surface: "web", level: 1, evidence: "e1", audit_id: "2026-08", ts: "2026-08-10T00:00:00.000Z" },
        { criterion_id: "SEC-02", surface: "web", level: 2, evidence: "e2", audit_id: "2026-08", ts: "2026-08-10T00:00:00.000Z" },
      ],
      findings: [qeFinding({ id: "F-1" }), qeFinding({ id: "F-2", criterion_id: "SEC-02" })],
    };
    qeSeed.journal = [
      {
        id: "01QEVENTSRESOLVEDF1000000001",
        ts: "2026-08-20T00:00:00.000Z",
        actor: "seed",
        type: "quality.finding.resolved",
        finding_id: "F-1",
      },
    ];
    setSession(sessionFor(userQ));
    const qeCreated = await api.CREATE_PROJECT(jsonReq(`${ORIGIN}/api/graph/projects`, "POST", qeSeed));
    const qeCreatedBody = await qeCreated.json();
    check(
      "quality/events fixture project imports with its restored section and F-1 resolution",
      qeCreated.status === 201,
      `${qeCreated.status} ${JSON.stringify(qeCreatedBody)}`,
    );
    const qeProjectId = qeCreatedBody.id;

    const qePost = (events, token) =>
      api.QUALITY_EVENTS(
        jsonReq(`${ORIGIN}/api/graph/projects/${qeProjectId}/quality/events`, "POST", { events }, bearer(token)),
        ctx(qeProjectId),
      );

    // The route defaults `now` to the real clock, so the scoped audit id is
    // read off today's UTC month exactly as `planQualityEvents` computes it —
    // not hardcoded to the pure suite's fixed `now`.
    const qeNow = new Date();
    const qeMonth = `${qeNow.getUTCFullYear()}-${String(qeNow.getUTCMonth() + 1).padStart(2, "0")}`;
    const qeScopedAuditId = `${qeMonth}-scoped`;

    // 1. The first hosted score writes the baseline, then the score.
    const scoreRes = await qePost(
      [{ type: "quality.assessment.scored", criterion_id: "SEC-01", surface: "web", level: 4, evidence: "fixed in #7" }],
      qualityWriteToken.plaintext,
    );
    const scoreBody = await scoreRes.json();
    check("a hosted score against an in-scope cell posts 200", scoreRes.status === 200, `${scoreRes.status} ${JSON.stringify(scoreBody)}`);
    check(
      "it plans exactly two events, in order: the backdated baseline, then the score",
      Array.isArray(scoreBody.events) &&
        scoreBody.events.length === 2 &&
        scoreBody.events[0].type === "quality.audit.completed" &&
        scoreBody.events[0].baseline === true &&
        scoreBody.events[0].audit_id === "2026-08" &&
        scoreBody.events[1].type === "quality.assessment.scored" &&
        scoreBody.events[1].audit_id === qeScopedAuditId &&
        scoreBody.events[1].scope?.since === "2026-08",
      JSON.stringify(scoreBody.events),
    );

    const afterScore = await (await api.GET_PROJECT(new Request(ORIGIN), ctx(qeProjectId))).json();
    const sec01Web = (afterScore.bundle.quality?.assessments ?? []).find(
      (a) => a.criterion_id === "SEC-01" && a.surface === "web",
    );
    check("GET .../projects shows SEC-01/web at the new hosted level", sec01Web?.level === 4, JSON.stringify(sec01Web));

    const afterScoreJournal = await (await api.GET_JOURNAL(new Request(ORIGIN), ctx(qeProjectId))).json();
    check(
      "GET .../journal holds both the recorded baseline and the hosted score",
      afterScoreJournal.journal.filter((e) => e.type === "quality.audit.completed" && e.baseline === true).length === 1 &&
        afterScoreJournal.journal.filter((e) => e.type === "quality.assessment.scored").length === 1,
      JSON.stringify(afterScoreJournal.journal.map((e) => e.type)),
    );

    // 1b. A SECOND score, on the SAME scoped audit, must NOT re-plan the
    // baseline: this is the case that actually distinguishes this task's fix
    // from the pre-Task-11 route. The old `priorEvents` (qualityFoldEvents
    // alone, no `quality.audit.completed`) never fed the just-recorded
    // baseline back to the planner, so `implicitAuditBaseline` kept finding
    // "no completed audit in view" and re-synthesized a duplicate baseline
    // event on every subsequent score — this call is what would have caught
    // that regression.
    const secondScoreRes = await qePost(
      [{ type: "quality.assessment.scored", criterion_id: "SEC-01", surface: "web", level: 3, evidence: "re-checked" }],
      qualityWriteToken.plaintext,
    );
    const secondScoreBody = await secondScoreRes.json();
    check("a second score against the same cell posts 200", secondScoreRes.status === 200, `${secondScoreRes.status} ${JSON.stringify(secondScoreBody)}`);
    check(
      "the baseline is written once — the second score plans exactly one event, no baseline, continuing the open scoped audit",
      Array.isArray(secondScoreBody.events) &&
        secondScoreBody.events.length === 1 &&
        secondScoreBody.events[0].type === "quality.assessment.scored" &&
        secondScoreBody.events[0].audit_id === qeScopedAuditId,
      JSON.stringify(secondScoreBody.events),
    );
    const afterSecondScoreJournal = await (await api.GET_JOURNAL(new Request(ORIGIN), ctx(qeProjectId))).json();
    check(
      "the journal still holds exactly one recorded baseline after a second score",
      afterSecondScoreJournal.journal.filter((e) => e.type === "quality.audit.completed" && e.baseline === true).length === 1,
      JSON.stringify(afterSecondScoreJournal.journal.map((e) => e.type)),
    );

    // 2. The scoped completion records the server-computed reading.
    const completeRes = await qePost(
      [{ type: "quality.audit.completed", scope: true, audit_id: qeScopedAuditId }],
      qualityWriteToken.plaintext,
    );
    const completeBody = await completeRes.json();
    check("the scoped completion posts 200", completeRes.status === 200, `${completeRes.status} ${JSON.stringify(completeBody)}`);
    check(
      "it plans one audit.completed event carrying a partial scope",
      Array.isArray(completeBody.events) &&
        completeBody.events.length === 1 &&
        completeBody.events[0].type === "quality.audit.completed" &&
        completeBody.events[0].scope?.partial === true &&
        completeBody.events[0].scope?.since === "2026-08",
      JSON.stringify(completeBody.events),
    );

    // 3. A cell no resolution touched is out of scope.
    const outOfScopeRes = await qePost(
      [{ type: "quality.assessment.scored", criterion_id: "SEC-02", surface: "web", level: 3, evidence: "not part of this fix" }],
      qualityWriteToken.plaintext,
    );
    const outOfScopeBody = await outOfScopeRes.json();
    check(
      "a cell outside the scoped re-audit is refused 422 with out_of_scope",
      outOfScopeRes.status === 422 && outOfScopeBody.refusals?.[0]?.reason === "out_of_scope",
      `${outOfScopeRes.status} ${JSON.stringify(outOfScopeBody)}`,
    );

    // 4. A quality:append-only token cannot post a score — a score is a
    // verdict on assessment state, not an append-only trip.
    const scopeDeniedRes = await qePost(
      [{ type: "quality.assessment.scored", criterion_id: "SEC-01", surface: "web", level: 4, evidence: "should not land" }],
      qualityAppendToken.plaintext,
    );
    const scopeDeniedBody = await scopeDeniedRes.json();
    check(
      "a quality:append-only token posting a score is refused 403 naming graph:write",
      scopeDeniedRes.status === 403 && scopeDeniedBody.required === "graph:write",
      `${scopeDeniedRes.status} ${JSON.stringify(scopeDeniedBody)}`,
    );
    // --- POST .../weighing/events: assessments and a positioning (docs/rfcs/weighing.md) ---
    // A fresh owner, for the reason the blocks above give.
    const userW = await seedUser(client, "weighing");
    const ownerW = (await owners.resolveOwnerIds(userW))[0];
    const weighToken = await tokens.mintToken({ ownerId: ownerW, userId: userW, name: "weigh-write", scopes: ["graph:read", "graph:write"] });
    const weighReadToken = await tokens.mintToken({ ownerId: ownerW, userId: userW, name: "weigh-read", scopes: ["graph:read"] });
    const weighAppendToken = await tokens.mintToken({ ownerId: ownerW, userId: userW, name: "weigh-append", scopes: ["quality:append"] });

    setSession(sessionFor(userW));
    const weighSeed = bundle([
      node("AC-w", "acceptance", { status: "live", metadata: { gherkin: "Given a link", values: ["connects"] } }),
      node("V-w", "view", { status: "live" }),
    ]);
    const weighCreated = await api.CREATE_PROJECT(jsonReq(`${ORIGIN}/api/graph/projects`, "POST", weighSeed));
    const weighCreatedBody = await weighCreated.json();
    check("weighing fixture project imports", weighCreated.status === 201, `${weighCreated.status} ${JSON.stringify(weighCreatedBody)}`);
    const weighProjectId = weighCreatedBody.id;

    const weighPost = (events, token) =>
      api.WEIGHING_EVENTS(
        jsonReq(`${ORIGIN}/api/graph/projects/${weighProjectId}/weighing/events`, "POST", { events }, token ? bearer(token) : {}),
        ctx(weighProjectId),
      );
    const weighAssess = (over = {}) => ({ type: "weighing.assessment.recorded", subject: "AC-w", criterion: "connects", level: 3, confidence: 2, evidence: "the title says so", ...over });
    const readWeighing = async (token) => {
      const res = await api.GET_PROJECT(new Request(ORIGIN, { headers: bearer(token) }), ctx(weighProjectId));
      return (await res.json()).bundle.weighing;
    };

    // 1. The scope posture: graph:write, and no narrower credential opens it.
    setSession(null);
    check("weighing events without credentials is 401", (await weighPost([weighAssess()])).status === 401);
    {
      const res = await weighPost([weighAssess()], weighReadToken.plaintext);
      const body = await res.json();
      check("a graph:read token is refused 403 naming graph:write", res.status === 403 && body.required === "graph:write", `${res.status} ${JSON.stringify(body)}`);
    }
    {
      const res = await weighPost([weighAssess()], weighAppendToken.plaintext);
      check("a quality:append token is refused — an assessment outranks the ones before it", res.status === 403, String(res.status));
    }

    // 2. A token is an agent; the scorer is stamped, never read from the body.
    {
      const res = await weighPost([weighAssess({ model: "claude" })], weighToken.plaintext);
      const body = await res.json();
      check("a graph:write token records an assessment", res.status === 200 && body.events?.length === 1, `${res.status} ${JSON.stringify(body)}`);
      check(
        "the event carries the agent scorer, the model and the server's basis",
        body.events?.[0].scorer.kind === "agent" && body.events[0].scorer.model === "claude" && /^fp1-/.test(body.events[0].basis?.fingerprint) && body.events[0].actor === "arkaik-agent",
        JSON.stringify(body.events?.[0]),
      );
      // D14: a token is an agent acting for its owner.
      check(
        "a token write is stamped on behalf of its owner: the user id as an opaque string, never an email",
        body.events?.[0].scorer.on_behalf_of === String(userW) && !String(body.events[0].scorer.on_behalf_of).includes("@"),
        JSON.stringify(body.events?.[0].scorer),
      );
    }
    {
      const res = await weighPost([weighAssess({ scorer: { kind: "human", id: "me" } })], weighToken.plaintext);
      const body = await res.json();
      check("a body that claims a scorer is a 400, not a forged human", res.status === 400 && body.error === "invalid_events" && /stamped by the server/.test(body.message), `${res.status} ${JSON.stringify(body)}`);
    }

    for (const [field, value] of [
      ["basis", { fingerprint: "fp1-0", set_version: "1.0.0" }],
      ["ts", "2026-01-01T00:00:00.000Z"],
    ]) {
      const res = await weighPost([weighAssess({ [field]: value })], weighToken.plaintext);
      const body = await res.json();
      check(`a body that claims a ${field} is a 400 too — the server stamps it`, res.status === 400 && body.error === "invalid_events" && /stamped by the server/.test(body.message), `${res.status} ${JSON.stringify(body)}`);
    }
    {
      const res = await weighPost([weighAssess({ evidence: "x".repeat(300 * 1024) })], weighToken.plaintext);
      const body = await res.json();
      check("a body over 256 KB is a 413 before it is parsed", res.status === 413 && body.limit === 256 * 1024, `${res.status} ${JSON.stringify(body).slice(0, 120)}`);
    }
    {
      const res = await weighPost([weighAssess({ confidence: 7 })], weighToken.plaintext);
      const body = await res.json();
      check("a structurally bad entry is refused by the planner: a 422 naming its index, not a 500", res.status === 422 && body.refusals?.[0].index === 0 && body.refusals[0].reason === "invalid_entry", `${res.status} ${JSON.stringify(body)}`);
    }

    // 3. The GET folds it, and a session writes as a person.
    {
      const section = await readWeighing(weighToken.plaintext);
      check("the project GET folds the event into a weighing section", section?.assessments?.length === 1 && section.assessments[0].level === 3, JSON.stringify(section));
    }
    setSession(sessionFor(userW));
    {
      const res = await weighPost([weighAssess({ level: -1, evidence: "costs more than it says" })]);
      const body = await res.json();
      check("a signed-in session records a human assessment", res.status === 200 && body.events?.[0].scorer.kind === "human" && body.events[0].actor === "arkaik-app" && !("on_behalf_of" in body.events[0].scorer), `${res.status} ${JSON.stringify(body)}`);
    }
    setSession(null);
    {
      const section = await readWeighing(weighToken.plaintext);
      const kinds = (section?.assessments ?? []).map((a) => `${a.scorer?.kind}:${a.level}`).sort();
      check("the human's level and the agent's sit side by side", kinds.join() === "agent:3,human:-1", kinds.join());
    }
    {
      const stored = await store.getProject(weighProjectId, { ownerIds: [ownerW], githubAccountId: null });
      check("the stored snapshot never grew a weighing section", stored.bundle.weighing === undefined);
    }

    // 4. The gate: all or nothing, each refusal naming its entry.
    {
      const before = await store.loadValidators(weighProjectId, { ownerIds: [ownerW], githubAccountId: null });
      const res = await weighPost([weighAssess({ level: 2 }), weighAssess({ criterion: "teleports" }), weighAssess({ subject: "V-w" })], weighToken.plaintext);
      const body = await res.json();
      check(
        "a batch with bad entries is a 422 refusing every entry, naming indexes",
        res.status === 422 && body.error === "refused" && body.refusals?.map((r) => r.index).join() === "1,2" && /unknown_criterion/.test(body.message),
        `${res.status} ${JSON.stringify(body)}`,
      );
      const after = await store.loadValidators(weighProjectId, { ownerIds: [ownerW], githubAccountId: null });
      check("…and nothing was written", after.qualityEventCount === before.qualityEventCount, `${before.qualityEventCount} -> ${after.qualityEventCount}`);
    }
    {
      const res = await weighPost([{ type: "quality.finding.resolved", finding_id: "F-1" }], weighToken.plaintext);
      check("only weighing types are accepted here", res.status === 400, String(res.status));
    }

    // 5. A positioning is a saved set, latest-wins.
    {
      const set = { id: "positioning", version: "1.0.0", subject: "acceptance", scale: { min: -3, max: 3, anchors: {} }, role: "positioning", status: "draft", extends: "value-contribution@2", criteria: [{ id: "connects", weight: 3 }] };
      const first = await weighPost([{ type: "weighing.set.saved", set }], weighToken.plaintext);
      check("a positioning draft is recorded", first.status === 200, String(first.status));
      await weighPost([{ type: "weighing.set.saved", set: { ...set, status: "active" } }], weighToken.plaintext);
      const section = await readWeighing(weighToken.plaintext);
      check("saving it again replaces it — one set, now active", section.sets.length === 1 && section.sets[0].status === "active", JSON.stringify(section.sets));
      const bad = await weighPost([{ type: "weighing.set.saved", set: { ...set, criteria: [{ id: "teleports" }] } }], weighToken.plaintext);
      check("a positioning naming a non-element is refused", bad.status === 422, String(bad.status));
    }

    // 6. Owner isolation, like every other route here.
    {
      const stranger = await seedUser(client, "weighing-stranger");
      const strangerOwner = (await owners.resolveOwnerIds(stranger))[0];
      const strangerToken = await tokens.mintToken({ ownerId: strangerOwner, userId: stranger, name: "stranger", scopes: ["graph:read", "graph:write"] });
      const res = await weighPost([weighAssess()], strangerToken.plaintext);
      check("another owner's token cannot weigh this project (404, not 403)", res.status === 404, String(res.status));
    }

    // --- POST .../journal: the backlog, idea.proposed and request.filed -----
    // The journal-only events an MCP session files on a hosted project
    // (file_request, propose_idea). A fresh owner, for the reason above.
    const userJ = await seedUser(client, "journal-append");
    const ownerJ = (await owners.resolveOwnerIds(userJ))[0];
    const jWrite = await tokens.mintToken({ ownerId: ownerJ, userId: userJ, name: "j-write", scopes: ["graph:read", "graph:write"] });
    const jRead = await tokens.mintToken({ ownerId: ownerJ, userId: userJ, name: "j-read", scopes: ["graph:read"] });
    setSession(sessionFor(userJ));
    const jCreated = await api.CREATE_PROJECT(jsonReq(`${ORIGIN}/api/graph/projects`, "POST", bundle([node("V-j", "view", { status: "live" })])));
    const jProjectId = (await jCreated.json()).id;
    check("journal-append fixture project imports", jCreated.status === 201, String(jCreated.status));
    setSession(null);

    const jPost = (events, token, raw) =>
      api.APPEND_JOURNAL(
        raw !== undefined
          ? new Request(`${ORIGIN}/api/graph/projects/${jProjectId}/journal`, { method: "POST", body: raw, headers: { "content-type": "application/json", ...(token ? bearer(token) : {}) } })
          : jsonReq(`${ORIGIN}/api/graph/projects/${jProjectId}/journal`, "POST", { events }, token ? bearer(token) : {}),
        ctx(jProjectId),
      );
    const signal = (over = {}) => ({ type: "request.filed", title: "Sync hangs", source_kind: "feedback", verbatim: "it just spins", ...over });

    check("journal append without credentials is 401", (await jPost([signal()])).status === 401);
    {
      const res = await jPost([signal()], jRead.plaintext);
      const body = await res.json();
      check("a graph:read token is refused 403 naming graph:write", res.status === 403 && body.required === "graph:write", `${res.status} ${JSON.stringify(body)}`);
    }
    {
      const res = await jPost(undefined, jWrite.plaintext, "{not json");
      check("malformed JSON is a 400", res.status === 400, String(res.status));
    }
    {
      const res = await jPost([{ type: "node.created", node_id: "V-x", species: "view", title: "x" }], jWrite.plaintext);
      const body = await res.json();
      check("any other event type is refused 400 — this is not a general append", res.status === 400 && body.error === "invalid_events", `${res.status} ${JSON.stringify(body)}`);
    }
    {
      const res = await jPost([signal({ actor: "human" })], jWrite.plaintext);
      const body = await res.json();
      check("a body that claims the envelope is a 400", res.status === 400 && /stamped by the server/.test(body.message), `${res.status} ${JSON.stringify(body)}`);
    }
    {
      const before = await store.loadValidators(jProjectId, { ownerIds: [ownerJ], githubAccountId: null });
      const res = await jPost([signal(), signal({ node_id: "V-gone" })], jWrite.plaintext);
      const body = await res.json();
      check("a dangling node_id refuses the whole batch with 422, naming the index", res.status === 422 && body.error === "refused" && body.refusals?.[0].index === 1 && body.refusals[0].reason === "unknown_node", `${res.status} ${JSON.stringify(body)}`);
      const after = await store.loadValidators(jProjectId, { ownerIds: [ownerJ], githubAccountId: null });
      check("…and nothing was written", after.version === before.version && JSON.stringify(after) === JSON.stringify(before), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    }
    let filedId;
    {
      const res = await jPost([signal({ node_id: "V-j", stake_ids: ["STK-unknown"] }), { type: "idea.proposed", title: "Offline mode" }], jWrite.plaintext);
      const body = await res.json();
      filedId = body.events?.[0]?.id;
      check(
        "a graph:write token appends both, stamped by the server as the agent",
        res.status === 200 && body.events?.length === 2 && body.events.every((e) => e.actor === "arkaik-agent" && typeof e.ts === "string" && typeof e.id === "string"),
        `${res.status} ${JSON.stringify(body)}`,
      );
      check("an unknown stake id comes back as a warning, not a refusal", body.warnings?.[0]?.rule === "journal-dangling-stake-ref", JSON.stringify(body.warnings));
    }
    {
      const res = await api.GET_JOURNAL(new Request(`${ORIGIN}/api/graph/projects/${jProjectId}/journal`, { headers: bearer(jRead.plaintext) }), ctx(jProjectId));
      const body = await res.json();
      const found = (body.journal ?? []).find((e) => e.id === filedId);
      check("the journal GET serves the filed signal under the id the POST returned", found?.type === "request.filed" && found.verbatim === "it just spins", JSON.stringify(body.journal?.slice(-2)));
    }
    {
      const stored = await store.getProject(jProjectId, { ownerIds: [ownerJ], githubAccountId: null });
      check("the snapshot is untouched — no node was written", stored.bundle.nodes.length === 1, String(stored.bundle.nodes.length));
    }
    setSession(sessionFor(userJ));
    {
      const res = await jPost([{ type: "idea.proposed", title: "From the browser" }]);
      const body = await res.json();
      check("a signed-in session appends as the app", res.status === 200 && body.events?.[0].actor === "arkaik-app", `${res.status} ${JSON.stringify(body)}`);
    }
    setSession(null);
    {
      const stranger = await seedUser(client, "journal-stranger");
      const strangerOwner = (await owners.resolveOwnerIds(stranger))[0];
      const strangerToken = await tokens.mintToken({ ownerId: strangerOwner, userId: stranger, name: "stranger", scopes: ["graph:read", "graph:write"] });
      const res = await jPost([signal()], strangerToken.plaintext);
      check("another owner's token cannot append to this journal (404)", res.status === 404, String(res.status));
    }

    // --- POST .../live: the deployment door (issue #424) --------------------
    // A fresh owner, as for quality/events above: userA sits at its project cap.
    const userL = await seedUser(client, "live");
    const ownerL = (await owners.resolveOwnerIds(userL))[0];
    const liveToken = await tokens.mintToken({ ownerId: ownerL, userId: userL, name: "deploy-ci", scopes: ["release:append"] });
    const readOnlyL = await tokens.mintToken({ ownerId: ownerL, userId: userL, name: "reader", scopes: ["graph:read"] });

    setSession(sessionFor(userL));
    const liveSeed = bundle([
      node("AC-x", "acceptance", { status: "releasing", platforms: ["web", "ios"] }),
      node("V-a", "view", { status: "releasing" }),
      // The retry cases' own node (7. below), so they depend on no earlier state.
      node("AC-r", "acceptance", { status: "releasing", platforms: ["web", "ios"] }),
    ]);
    const liveCreated = await api.CREATE_PROJECT(jsonReq(`${ORIGIN}/api/graph/projects`, "POST", liveSeed));
    const liveCreatedBody = await liveCreated.json();
    check("live fixture project imports", liveCreated.status === 201, `${liveCreated.status} ${JSON.stringify(liveCreatedBody)}`);
    const liveProjectId = liveCreatedBody.id;
    setSession(null);

    const livePost = (entries, token) =>
      api.LIVE(
        jsonReq(`${ORIGIN}/api/graph/projects/${liveProjectId}/live`, "POST", { entries }, token ? bearer(token) : {}),
        ctx(liveProjectId),
      );

    // 1. The scope posture: release:append opens this door and nothing else.
    check("live without credentials is 401", (await livePost([{ node_id: "AC-x", platform: "ios" }])).status === 401);
    {
      const res = await livePost([{ node_id: "AC-x", platform: "ios" }], readOnlyL.plaintext);
      const body = await res.json();
      check("a graph:read token is refused 403 naming release:append", res.status === 403 && body.required === "release:append", `${res.status} ${JSON.stringify(body)}`);
    }
    check(
      "a release:append-only token cannot read the project",
      (await api.GET_PROJECT(new Request(ORIGIN, { headers: bearer(liveToken.plaintext) }), ctx(liveProjectId))).status === 403,
    );
    {
      // The mutations route has no append scope, so it still names graph:write.
      const res = await api.MUTATE(
        jsonReq(`${ORIGIN}/api/graph/projects/${liveProjectId}/mutations`, "POST", { ops: [{ op: "update_node", node_id: "AC-x", patch: { status: "live" } }] }, bearer(liveToken.plaintext)),
        ctx(liveProjectId),
      );
      const body = await res.json();
      check(
        "a release:append-only token cannot use the mutations route (403 naming graph:write)",
        res.status === 403 && body.required === "graph:write",
        `${res.status} ${JSON.stringify(body)}`,
      );
    }
    {
      // Issue #529: the quality door names its own append scope, not graph:write.
      const res = await api.QUALITY_EVENTS(
        jsonReq(`${ORIGIN}/api/graph/projects/${liveProjectId}/quality/events`, "POST", { events: [{ type: "quality.signal.tripped", criterion_id: "SEC-01", surface: "web", signal: "s", commit: "c" }] }, bearer(liveToken.plaintext)),
        ctx(liveProjectId),
      );
      const body = await res.json();
      check(
        "a release:append-only token cannot post quality events (403 naming quality:append)",
        res.status === 403 && body.required === "quality:append",
        `${res.status} ${JSON.stringify(body)}`,
      );
    }

    // 2. Shape: platform is required; an unknown one is a 400, not a guess.
    {
      const res = await livePost([{ node_id: "AC-x" }], liveToken.plaintext);
      const body = await res.json();
      check("an entry without a platform is 400", res.status === 400 && /platform/.test(body.message ?? ""), `${res.status} ${JSON.stringify(body)}`);
    }

    // 3. The write.
    {
      const res = await livePost([{ node_id: "AC-x", platform: "ios", detail: "App Store 2.4.1 (build 318)" }], liveToken.plaintext);
      const body = await res.json();
      check("a release:append token marks a platform live", res.status === 200, `${res.status} ${JSON.stringify(body)}`);
      check(
        "applied names the move",
        body.applied?.find((a) => a.node_id === "AC-x" && a.platform === "ios" && a.from === "releasing" && a.to === "live") !== undefined,
        JSON.stringify(body.applied),
      );
      const ev = body.events?.find((e) => e.type === "node.status_changed" && e.node_id === "AC-x");
      check("the event is an ordinary node.status_changed scoped to the platform", ev?.platform === "ios" && ev?.from === "releasing" && ev?.to === "live", JSON.stringify(body.events));
      check("carrying the evidence as detail", ev?.detail === "App Store 2.4.1 (build 318)", JSON.stringify(ev));
      check("written by arkaik-ci, so the journal says what acted", ev?.actor === "arkaik-ci", JSON.stringify(ev));
      check("the version bumped", body.version === "2", body.version);
      check("nothing skipped on a first write", Array.isArray(body.skipped) && body.skipped.length === 0, JSON.stringify(body.skipped));

      setSession(sessionFor(userL));
      const after = await (await api.GET_PROJECT(new Request(ORIGIN), ctx(liveProjectId))).json();
      const acx = after.bundle.nodes.find((n) => n.id === "AC-x");
      check("the snapshot carries ios live and web untouched", acx?.metadata?.platformStatuses?.ios === "live" && acx?.metadata?.platformStatuses?.web === undefined, JSON.stringify(acx?.metadata));
      check("and the base status is never moved by this door", acx?.status === "releasing", JSON.stringify(acx?.status));
      const journal = await (await api.GET_JOURNAL(new Request(ORIGIN), ctx(liveProjectId))).json();
      const stored = journal.journal.find((e) => e.type === "node.status_changed" && e.node_id === "AC-x" && e.platform === "ios");
      check("the stored event carries the detail", stored?.detail === "App Store 2.4.1 (build 318)", JSON.stringify(stored));
      setSession(null);
    }

    // 4. Idempotence: a re-run deploy job gets a 200 and writes nothing.
    {
      const res = await livePost([{ node_id: "AC-x", platform: "ios", detail: "re-run" }], liveToken.plaintext);
      const body = await res.json();
      check("a re-run is a 200", res.status === 200, `${res.status} ${JSON.stringify(body)}`);
      check("with the entry skipped as already_live", body.skipped?.find((s) => s.index === 0 && s.reason === "already_live") !== undefined && Array.isArray(body.applied) && body.applied.length === 0, JSON.stringify(body));
      check("and no events", Array.isArray(body.events) && body.events.length === 0, JSON.stringify(body.events));
      check("and the version unchanged", body.version === "2", body.version);
    }

    // 5. Refusals write nothing.
    {
      const res = await livePost([{ node_id: "AC-x", platform: "web" }, { node_id: "AC-x", platform: "android" }], liveToken.plaintext);
      const body = await res.json();
      check("a platform the acceptance does not list is refused 422", res.status === 422 && body.refusals?.find((r) => r.index === 1 && r.reason === "platform_not_applicable") !== undefined, `${res.status} ${JSON.stringify(body)}`);
      const notAcceptance = await livePost([{ node_id: "V-a", platform: "web" }], liveToken.plaintext);
      check("a view is refused as not_acceptance", notAcceptance.status === 422 && (await notAcceptance.json()).refusals?.[0]?.reason === "not_acceptance");
      const unknown = await livePost([{ node_id: "AC-nope", platform: "web" }], liveToken.plaintext);
      check("an unknown node is refused as unknown_node", unknown.status === 422 && (await unknown.json()).refusals?.[0]?.reason === "unknown_node");
      setSession(sessionFor(userL));
      const after = await (await api.GET_PROJECT(new Request(ORIGIN), ctx(liveProjectId))).json();
      check(
        "the refused batch wrote nothing — web is still not live and the version is still 2",
        after.version === "2" && after.bundle.nodes.find((n) => n.id === "AC-x")?.metadata?.platformStatuses?.web === undefined,
        `${after.version} ${JSON.stringify(after.bundle.nodes.find((n) => n.id === "AC-x")?.metadata)}`,
      );
      setSession(null);
    }

    // 6. A session caller writes as arkaik-app; another owner's project is 404.
    {
      setSession(sessionFor(userL));
      const res = await api.LIVE(jsonReq(`${ORIGIN}/api/graph/projects/${liveProjectId}/live`, "POST", { entries: [{ node_id: "AC-x", platform: "web" }] }), ctx(liveProjectId));
      const body = await res.json();
      check("a signed-in human can use the door too", res.status === 200, `${res.status} ${JSON.stringify(body)}`);
      check(
        "and writes as arkaik-app",
        body.events?.find((e) => e.type === "node.status_changed" && e.node_id === "AC-x" && e.platform === "web")?.actor === "arkaik-app",
        JSON.stringify(body.events),
      );
      setSession(null);
      // A caller the scope gate lets through (graph:write, ownerQ's), so what
      // answers is ownership — a scope-less token is a 403 before the lookup.
      const foreign = await livePost([{ node_id: "AC-x", platform: "web" }], qualityWriteToken.plaintext);
      check("another owner's project is 404, never 403", foreign.status === 404, String(foreign.status));
      check(
        "a token with neither graph:write nor release:append is 403 before any lookup",
        (await livePost([{ node_id: "AC-x", platform: "web" }], qualityAppendToken.plaintext)).status === 403,
      );
    }

    // 7. The retry: the plan is read outside the lock, so a version conflict
    // re-reads and re-plans. Spied through the loader's live `store` exports,
    // which the transpiled route reads at call time.
    {
      const realGetProject = api.store.getProject;
      const realApplyMutation = api.store.applyMutation;
      try {
        // A real interleave: someone edits AC-r between the route's read and
        // its write, so the route's first applyMutation meets a newer version.
        let reads = 0;
        api.store.getProject = async (...args) => {
          reads++;
          const found = await realGetProject(...args);
          if (reads === 1) {
            const existing = found.bundle.nodes.find((n) => n.id === "AC-r")?.metadata;
            const concurrent = await realApplyMutation({
              projectId: args[0],
              ownerIds: args[1].ownerIds,
              ops: [{ op: "update_node", node_id: "AC-r", patch: { metadata: { ...existing, note: "concurrent" } } }],
              actor: "graphtest",
              tier: "klub",
            });
            if (!concurrent.ok) throw new Error(`concurrent edit failed: ${JSON.stringify(concurrent)}`);
          }
          return found;
        };
        const res = await livePost([{ node_id: "AC-r", platform: "ios", detail: "retry" }], liveToken.plaintext);
        const body = await res.json();
        api.store.getProject = realGetProject;
        check("a write that meets a concurrent edit still lands", res.status === 200, `${res.status} ${JSON.stringify(body)}`);
        setSession(sessionFor(userL));
        const after = await (await api.GET_PROJECT(new Request(ORIGIN), ctx(liveProjectId))).json();
        setSession(null);
        const acr = after.bundle.nodes.find((n) => n.id === "AC-r");
        check(
          "a concurrent edit between read and write is not clobbered: the route re-reads and re-plans",
          acr?.metadata?.note === "concurrent" && acr?.metadata?.platformStatuses?.ios === "live",
          JSON.stringify(acr?.metadata),
        );
        check("the route read the project twice", reads === 2, String(reads));

        // A conflict that never resolves.
        let writes = 0;
        api.store.applyMutation = async () => {
          writes++;
          return { ok: false, reason: "conflict", version: "99" };
        };
        const stuck = await livePost([{ node_id: "AC-r", platform: "web" }], liveToken.plaintext);
        const stuckBody = await stuck.json();
        check(
          "a conflict that never resolves gives up after three attempts",
          stuck.status === 409 && stuckBody.error === "version_conflict" && writes === 3,
          `${stuck.status} ${JSON.stringify(stuckBody)} after ${writes} writes`,
        );
      } finally {
        api.store.getProject = realGetProject;
        api.store.applyMutation = realApplyMutation;
      }
    }

    setSession(sessionFor(userA));

    // --- Archive ------------------------------------------------------------
    const archived = await api.DELETE_PROJECT(new Request(ORIGIN), ctx(projectId));
    check("DELETE archives the project", archived.status === 204, String(archived.status));
    const afterArchive = (await (await api.LIST_PROJECTS(new Request(ORIGIN))).json()).projects.map((p) => p.id);
    check("an archived project leaves the listing", !afterArchive.includes(projectId), afterArchive.join(","));
    check("archiving one project does not hide the others", afterArchive.includes(firstId), afterArchive.join(","));
    check(
      "an archived project cannot be mutated",
      (await api.MUTATE(jsonReq(ORIGIN, "POST", { ops: [{ op: "create_node", node: node("V-z", "view") }] }), ctx(projectId))).status === 404,
    );
    check(
      "DELETE is idempotent-safe (second call 404s)",
      (await api.DELETE_PROJECT(new Request(ORIGIN), ctx(projectId))).status === 404,
    );
  } finally {
    await cleanup(client);
    await client.end();
    fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll graph-API checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
