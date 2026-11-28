#!/usr/bin/env node

/**
 * Integration tests for read-only project sharing
 * (db/migrations/014_project_shares.sql, lib/services/graph/shares.ts).
 *
 * Run against a real Postgres whose schema was applied by `npm run db:migrate`.
 * Only NextAuth is stubbed. This file grows across the sharing stack; for now it
 * pins the share store: idempotent add, the 25-share cap, revoke, and the
 * cascade from the project row.
 *
 * Test rows use the `sharetest-%@example.com` email pattern and are cleaned up
 * at start and end, so local re-runs are idempotent.
 */

const fs = require("fs");
const path = require("path");
const ts = require("typescript");
const { Client } = require("pg");
const { loadGraphApi } = require("./load-graph-api");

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

const sessionFor = (userId) => ({ user: { id: String(userId), name: "sharetest" } });

function jsonReq(url, method, body, headers = {}) {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function bundle() {
  return {
    schema_version: 3,
    project: {
      id: "gp",
      title: "Share test",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
    nodes: [
      { id: "V-a", project_id: "gp", species: "view", title: "V-a", status: "idea", platforms: ["web"] },
    ],
    edges: [],
  };
}

async function seedUser(client, label) {
  const email = `sharetest-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  const { rows } = await client.query(
    `insert into users (name, email) values ($1, $2) returning id`,
    [`sharetest ${label}`, email],
  );
  return rows[0].id;
}

async function cleanup(client) {
  const { rows } = await client.query(
    `select id from users where email like 'sharetest-%@example.com'`,
  );
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return;
  const ownerIds = ids.map((id) => `own-u${id}`);
  // project_shares cascades from graph_projects and from users.
  await client.query(`delete from graph_projects where owner_id = any($1::text[])`, [ownerIds]);
  await client.query(`delete from api_tokens where user_id = any($1::int[])`, [ids]);
  await client.query(`delete from owner_members where user_id = any($1::int[])`, [ids]);
  await client.query(`delete from owners where id = any($1::text[])`, [ownerIds]);
  await client.query(`delete from accounts where "userId" = any($1::int[])`, [ids]);
  await client.query(`delete from users where id = any($1::int[])`, [ids]);
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set — this integration test needs a migrated Postgres.");
    process.exit(1);
  }
  process.env.AUTH_SECRET ||= "sharetest-secret";
  process.env.AUTH_GITHUB_ID ||= "sharetest-id";
  process.env.AUTH_GITHUB_SECRET ||= "sharetest-secret";

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await cleanup(client);

  const api = loadGraphApi();
  const { shares, owners, setSession } = api;

  try {
    const owner = await seedUser(client, "owner");
    await owners.resolveOwnerIds(owner);

    setSession(sessionFor(owner));
    const created = await api.CREATE_PROJECT(
      jsonReq(`${ORIGIN}/api/graph/projects`, "POST", bundle()),
    );
    const projectId = (await created.json()).id;
    check("the owner's project was created", created.status === 201 && !!projectId, String(created.status));

    // --- add ----------------------------------------------------------------
    check("a project starts with no shares", (await shares.listShares(projectId)).length === 0);

    const first = await shares.addShare({
      projectId,
      providerAccountId: "1001",
      login: "alice",
      invitedBy: owner,
    });
    check("addShare reports a new share as created", first.ok === true && first.created === true, JSON.stringify(first));
    check(
      "addShare returns the stored share",
      first.ok && first.share.providerAccountId === "1001" && first.share.login === "alice" && typeof first.share.createdAt === "string",
      JSON.stringify(first),
    );

    const again = await shares.addShare({
      projectId,
      providerAccountId: "1001",
      login: "Alice-renamed",
      invitedBy: owner,
    });
    check("the same account again is created:false", again.ok === true && again.created === false, JSON.stringify(again));
    check("the idempotent hit returns the existing row untouched", again.ok && again.share.login === "alice", JSON.stringify(again));
    check("the idempotent add left exactly one share", (await shares.listShares(projectId)).length === 1);

    // --- the cap ------------------------------------------------------------
    for (let i = 2; i <= 25; i++) {
      const r = await shares.addShare({
        projectId,
        providerAccountId: String(1000 + i),
        login: `user${i}`,
        invitedBy: owner,
      });
      if (!(r.ok && r.created)) check(`share #${i} lands`, false, JSON.stringify(r));
    }
    check("25 shares are allowed", (await shares.listShares(projectId)).length === 25);

    const over = await shares.addShare({
      projectId,
      providerAccountId: "2000",
      login: "one-too-many",
      invitedBy: owner,
    });
    check("a 26th distinct share is refused with share_limit", over.ok === false && over.reason === "share_limit", JSON.stringify(over));
    check("the refused share was not stored", (await shares.listShares(projectId)).length === 25);

    const atCapAgain = await shares.addShare({
      projectId,
      providerAccountId: "1001",
      login: "alice",
      invitedBy: owner,
    });
    check("re-inviting an existing account at the cap is still idempotent", atCapAgain.ok === true && atCapAgain.created === false, JSON.stringify(atCapAgain));

    // --- concurrency: racing invites cannot overshoot the cap ---------------
    // Free exactly one slot (25 -> 24), then race several distinct invites at
    // it: exactly one may land.
    await shares.removeShare(projectId, "1025");
    check("a slot was freed (24 shares)", (await shares.listShares(projectId)).length === 24);
    const race = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        shares.addShare({ projectId, providerAccountId: String(3000 + i), login: `racer${i}`, invitedBy: owner }),
      ),
    );
    const landed = race.filter((r) => r.ok && r.created).length;
    const refused = race.filter((r) => !r.ok && r.reason === "share_limit").length;
    check("exactly one of 8 racing invites lands on the last slot", landed === 1 && refused === 7, `landed=${landed} refused=${refused}`);
    check("the cap holds at 25 after the race", (await shares.listShares(projectId)).length === 25);
    // Put the count back to what the sections below expect (25 -> remove the racer).
    const racer = race.find((r) => r.ok && r.created);
    await shares.removeShare(projectId, racer.share.providerAccountId);
    await shares.addShare({ projectId, providerAccountId: "1025", login: "user25", invitedBy: owner });

    // --- order --------------------------------------------------------------
    const listed = await shares.listShares(projectId);
    check("listShares is ordered by created_at", listed[0].providerAccountId === "1001", listed[0].providerAccountId);

    // --- remove -------------------------------------------------------------
    check("removeShare returns true for a real share", (await shares.removeShare(projectId, "1001")) === true);
    check("a second removeShare returns false", (await shares.removeShare(projectId, "1001")) === false);
    check("the removed share is gone from the list", (await shares.listShares(projectId)).length === 24);

    // --- cascade ------------------------------------------------------------
    await client.query(`delete from graph_projects where id = $1`, [projectId]);
    const left = await client.query(`select 1 from project_shares where project_id = $1`, [projectId]);
    check("deleting the project row cascades its shares away", left.rowCount === 0, String(left.rowCount));

    // --- the role constraint -----------------------------------------------
    const other = await api.CREATE_PROJECT(jsonReq(`${ORIGIN}/api/graph/projects`, "POST", bundle()));
    const otherId = (await other.json()).id;
    let roleRefused = false;
    let roleCode = null;
    try {
      await client.query(
        `insert into project_shares (project_id, provider_account_id, login, role, invited_by)
         values ($1, '9', 'x', 'editor', $2)`,
        [otherId, owner],
      );
    } catch (err) {
      roleCode = err.code;
      roleRefused = err.code === "23514";
    }
    check("only the viewer role is accepted (check violation 23514)", roleRefused, `code=${roleCode}`);

    // --- the caller learns its GitHub account id ----------------------------
    const gh = await seedUser(client, "ghcaller");
    await client.query(
      `insert into accounts ("userId", type, provider, "providerAccountId")
       values ($1, 'oauth', 'github', '9000001')`,
      [gh],
    );
    setSession(sessionFor(gh));
    const sessionCaller = await api.auth.getCaller(new Request(ORIGIN));
    check(
      "a session caller carries its GitHub account id",
      sessionCaller?.via === "session" && sessionCaller.githubAccountId === "9000001",
      JSON.stringify(sessionCaller),
    );

    const ghOwner = (await owners.resolveOwnerIds(gh))[0];
    const minted = await api.tokens.mintToken({
      ownerId: ghOwner,
      userId: gh,
      name: "gh-token",
      scopes: ["graph:read"],
    });
    const tokenCaller = await api.auth.getCaller(
      new Request(ORIGIN, { headers: { authorization: `Bearer ${minted.plaintext}` } }),
    );
    check(
      "a token caller has githubAccountId null",
      tokenCaller?.via === "token" && tokenCaller.githubAccountId === null,
      JSON.stringify(tokenCaller),
    );

    const noGh = await seedUser(client, "nogh");
    setSession(sessionFor(noGh));
    const noGhCaller = await api.auth.getCaller(new Request(ORIGIN));
    check(
      "a session user with no GitHub account has githubAccountId null",
      noGhCaller?.githubAccountId === null,
      JSON.stringify(noGhCaller),
    );

    // --- reads match "owned or shared" --------------------------------------
    const O = await seedUser(client, "reads-owner");
    const R = await seedUser(client, "reads-reader");
    const S = await seedUser(client, "reads-stranger");
    for (const u of [O, R, S]) await owners.resolveOwnerIds(u);
    await client.query(
      `insert into accounts ("userId", type, provider, "providerAccountId")
       values ($1, 'oauth', 'github', '9000002')`,
      [R],
    );

    const createFor = async (userId) => {
      setSession(sessionFor(userId));
      const res = await api.CREATE_PROJECT(jsonReq(`${ORIGIN}/api/graph/projects`, "POST", bundle()));
      return (await res.json()).id;
    };
    const P1 = await createFor(O);
    const P2 = await createFor(O);
    check("reads: owner has two projects", !!P1 && !!P2 && P1 !== P2);

    const shareP1 = await shares.addShare({ projectId: P1, providerAccountId: "9000002", login: "reader", invitedBy: O });
    check("reads: P1 is shared with the reader (P2 is not)", shareP1.ok === true);

    const ctx = (id) => ({ params: Promise.resolve({ projectId: id }) });
    const url = (id, tail = "") => `${ORIGIN}/api/graph/projects/${id}${tail}`;

    setSession(sessionFor(R));
    const getP1 = await api.GET_PROJECT(new Request(url(P1)), ctx(P1));
    check("reader: GET project P1 is 200", getP1.status === 200, String(getP1.status));
    const p1Body = await getP1.json();
    check("reader: P1 comes back with its bundle", p1Body.bundle?.nodes?.length === 1, JSON.stringify(p1Body).slice(0, 120));
    const etagP1 = getP1.headers.get("etag");

    for (const [name, fn, tail] of [
      ["nodes", api.GET_NODES, "/nodes"],
      ["edges", api.GET_EDGES, "/edges"],
      ["journal", api.GET_JOURNAL, "/journal"],
      ["journal page", api.GET_JOURNAL_PAGE, "/journal/page"],
      ["journal stats", api.GET_JOURNAL_STATS, "/journal/stats"],
      ["export", api.EXPORT, "/export"],
    ]) {
      const res = await fn(new Request(url(P1, tail)), ctx(P1));
      check(`reader: GET ${name} on P1 is 200`, res.status === 200, String(res.status));
      const sibling = await fn(new Request(url(P2, tail)), ctx(P2));
      check(`reader: GET ${name} on sibling P2 is 404`, sibling.status === 404, String(sibling.status));
    }

    const getP2 = await api.GET_PROJECT(new Request(url(P2)), ctx(P2));
    check("reader: GET project P2 (not shared) is 404 — a share never exposes a sibling", getP2.status === 404, String(getP2.status));
    const cond = await api.GET_PROJECT(
      new Request(url(P1), { headers: { "if-none-match": etagP1 } }),
      ctx(P1),
    );
    check("reader: conditional GET P1 with its ETag is 304", cond.status === 304, String(cond.status));
    const condSibling = await api.GET_PROJECT(
      new Request(url(P2), { headers: { "if-none-match": etagP1 } }),
      ctx(P2),
    );
    check("reader: conditional GET on P2 is 404, not 304", condSibling.status === 404, String(condSibling.status));

    const readerList = await (await api.LIST_PROJECTS(new Request(`${ORIGIN}/api/graph/projects`))).json();
    const readerP1 = readerList.projects.find((p) => p.id === P1);
    check(
      "reader: the listing carries P1 as a viewer row, sharedBy the inviter",
      readerP1?.access === "viewer" && readerP1.sharedBy === "sharetest reads-owner",
      JSON.stringify(readerP1),
    );
    check("reader: the listing does not carry P2", !readerList.projects.some((p) => p.id === P2));

    setSession(sessionFor(O));
    const ownerList = await (await api.LIST_PROJECTS(new Request(`${ORIGIN}/api/graph/projects`))).json();
    const ownerRows = ownerList.projects.filter((p) => p.id === P1 || p.id === P2);
    check(
      "owner: the listing shows P1 and P2 as owner rows with no sharedBy",
      ownerRows.length === 2 && ownerRows.every((p) => p.access === "owner" && !("sharedBy" in p)),
      JSON.stringify(ownerRows),
    );

    setSession(sessionFor(S));
    const strangerGet = await api.GET_PROJECT(new Request(url(P1)), ctx(P1));
    check("stranger: GET project P1 is 404", strangerGet.status === 404, String(strangerGet.status));

    // A token minted by the reader never carries the share.
    const readerOwner = (await owners.resolveOwnerIds(R))[0];
    const readerToken = await api.tokens.mintToken({
      ownerId: readerOwner,
      userId: R,
      name: "reader-token",
      scopes: ["graph:read"],
    });
    setSession(null);
    const tokenGet = await api.GET_PROJECT(
      new Request(url(P1), { headers: { authorization: `Bearer ${readerToken.plaintext}` } }),
      ctx(P1),
    );
    check("token minted by the reader: GET project P1 is 404", tokenGet.status === 404, String(tokenGet.status));

    // Invite before sign-in: the share exists before any account does.
    const preShare = await shares.addShare({ projectId: P2, providerAccountId: "9000003", login: "latecomer", invitedBy: O });
    check("invite-before-sign-in: the share was stored with no account yet", preShare.ok === true);
    const U = await seedUser(client, "reads-latecomer");
    await owners.resolveOwnerIds(U);
    await client.query(
      `insert into accounts ("userId", type, provider, "providerAccountId")
       values ($1, 'oauth', 'github', '9000003')`,
      [U],
    );
    setSession(sessionFor(U));
    const lateGet = await api.GET_PROJECT(new Request(url(P2)), ctx(P2));
    check("invite-before-sign-in: the invitee reads P2 on first sign-in", lateGet.status === 200, String(lateGet.status));

    // sharedBy never falls back to an email or an empty string.
    await client.query(`update users set name = '' where id = $1`, [O]);
    setSession(sessionFor(R));
    const anonList = await (await api.LIST_PROJECTS(new Request(`${ORIGIN}/api/graph/projects`))).json();
    check(
      "reader: an inviter with no name reads as 'another Arkaik user'",
      anonList.projects.find((p) => p.id === P1)?.sharedBy === "another Arkaik user",
      JSON.stringify(anonList.projects.find((p) => p.id === P1)),
    );

    // Revoke: the next read is a 404.
    await shares.removeShare(P1, "9000002");
    const revoked = await api.GET_PROJECT(new Request(url(P1)), ctx(P1));
    check("reader: after revoke, GET project P1 is 404", revoked.status === 404, String(revoked.status));
    const revokedCond = await api.GET_PROJECT(
      new Request(url(P1), { headers: { "if-none-match": etagP1 } }),
      ctx(P1),
    );
    check("reader: after revoke, a conditional GET is 404, not 304", revokedCond.status === 404, String(revokedCond.status));


    // --- readers' writes are refused (403 read_only) ------------------------
    const WO = await seedUser(client, "writes-owner");
    const WR = await seedUser(client, "writes-reader");
    const WS = await seedUser(client, "writes-stranger");
    for (const u of [WO, WR, WS]) await owners.resolveOwnerIds(u);
    await client.query(
      `insert into accounts ("userId", type, provider, "providerAccountId")
       values ($1, 'oauth', 'github', '9100001')`,
      [WR],
    );
    const PW = await createFor(WO);
    const shareW = await shares.addShare({ projectId: PW, providerAccountId: "9100001", login: "wreader", invitedBy: WO });
    check("writes: PW is shared with the reader", shareW.ok === true);

    // projectAccess, directly — owner / viewer / stranger / archived.
    const { store } = api;
    const WOwnerIds = await owners.resolveOwnerIds(WO);
    const WReaderIds = await owners.resolveOwnerIds(WR);
    const WStrangerIds = await owners.resolveOwnerIds(WS);
    check(
      "projectAccess: the owner is \"owner\"",
      (await store.projectAccess(PW, { ownerIds: WOwnerIds, githubAccountId: null })) === "owner",
    );
    check(
      "projectAccess: the invitee is \"viewer\"",
      (await store.projectAccess(PW, { ownerIds: WReaderIds, githubAccountId: "9100001" })) === "viewer",
    );
    check(
      "projectAccess: a stranger is null",
      (await store.projectAccess(PW, { ownerIds: WStrangerIds, githubAccountId: "9100999" })) === null,
    );
    check(
      "projectAccess: the invitee's owners WITHOUT their GitHub id is null (a token)",
      (await store.projectAccess(PW, { ownerIds: WReaderIds, githubAccountId: null })) === null,
    );
    check(
      "projectAccess: an unknown project is null",
      (await store.projectAccess("no-such-project", { ownerIds: WOwnerIds, githubAccountId: null })) === null,
    );

    const archivedId = await createFor(WO);
    await shares.addShare({ projectId: archivedId, providerAccountId: "9100001", login: "wreader", invitedBy: WO });
    // The reader can read it before the owner archives it — capture its ETag.
    setSession(sessionFor(WR));
    const preArchive = await api.GET_PROJECT(new Request(url(archivedId)), ctx(archivedId));
    check("archived: the reader reads the shared project before it is archived", preArchive.status === 200, String(preArchive.status));
    const preArchiveEtag = preArchive.headers.get("etag");
    setSession(sessionFor(WO));
    const archiveRes = await api.DELETE_PROJECT(new Request(url(archivedId), { method: "DELETE" }), ctx(archivedId));
    check("writes: the owner archived a project", archiveRes.status === 204, String(archiveRes.status));
    check(
      "projectAccess: an archived project still resolves for its owner",
      (await store.projectAccess(archivedId, { ownerIds: WOwnerIds, githubAccountId: null })) === "owner",
    );
    const ownerArchivedGet = await api.GET_PROJECT(new Request(url(archivedId)), ctx(archivedId));
    check("archived: the owner still reads their archived project (200)", ownerArchivedGet.status === 200, String(ownerArchivedGet.status));
    check(
      "projectAccess: an archived project is null for its reader — archiving takes it away",
      (await store.projectAccess(archivedId, { ownerIds: WReaderIds, githubAccountId: "9100001" })) === null,
    );
    setSession(sessionFor(WR));
    const readerArchivedGet = await api.GET_PROJECT(new Request(url(archivedId)), ctx(archivedId));
    check("archived: the reader's GET is 404", readerArchivedGet.status === 404, String(readerArchivedGet.status));
    const readerArchivedCond = await api.GET_PROJECT(
      new Request(url(archivedId), { headers: { "if-none-match": preArchiveEtag } }),
      ctx(archivedId),
    );
    check("archived: the reader's conditional GET is 404, not 304", readerArchivedCond.status === 404, String(readerArchivedCond.status));
    const readerArchivedExport = await api.EXPORT(new Request(url(archivedId, "/export")), ctx(archivedId));
    check("archived: the reader's export is 404", readerArchivedExport.status === 404, String(readerArchivedExport.status));
    const readerListAfterArchive = await (await api.LIST_PROJECTS(new Request(`${ORIGIN}/api/graph/projects`))).json();
    check(
      "archived: the reader's listing no longer carries it",
      !readerListAfterArchive.projects.some((p) => p.id === archivedId),
    );
    const archivedWrite = await api.MUTATE(
      jsonReq(url(archivedId, "/mutations"), "POST", { ops: [{ op: "create_node", node: { id: "V-z", project_id: "gp", species: "view", title: "z", status: "idea", platforms: ["web"] } }] }),
      ctx(archivedId),
    );
    check("writes: a reader of an ARCHIVED project is refused like a stranger (404)", archivedWrite.status === 404, String(archivedWrite.status));

    // Every write handler, called as the reader with a body that WOULD work for
    // the owner. The state must not move: not the version, not one event.
    const state = async () => {
      const v = await client.query(`select version from graph_projects where id = $1`, [PW]);
      const e = await client.query(`select count(*)::int as n from graph_events where project_id = $1`, [PW]);
      return `${v.rows[0].version}/${e.rows[0].n}`;
    };
    const before = await state();
    const newNode = { id: "V-w", project_id: "gp", species: "view", title: "V-w", status: "idea", platforms: ["web"] };
    const writeCalls = [
      ["PATCH project", () => api.PATCH_PROJECT(jsonReq(url(PW), "PATCH", { project: { description: "edited by a reader" } }), ctx(PW))],
      ["DELETE project", () => api.DELETE_PROJECT(new Request(url(PW), { method: "DELETE" }), ctx(PW))],
      ["POST mutations", () => api.MUTATE(jsonReq(url(PW, "/mutations"), "POST", { ops: [{ op: "create_node", node: newNode }] }), ctx(PW))],
      ["PUT bundle", () => api.PUT_BUNDLE(jsonReq(url(PW, "/bundle"), "PUT", bundle(), { "if-match": '"1"' }), ctx(PW))],
      ["POST journal", () => api.APPEND_JOURNAL(jsonReq(url(PW, "/journal"), "POST", { events: [{ type: "request.filed", title: "Sync hangs", source_kind: "feedback", verbatim: "it just spins" }] }), ctx(PW))],
      ["POST quality/events", () => api.QUALITY_EVENTS(jsonReq(url(PW, "/quality/events"), "POST", { events: [{ type: "quality.signal.tripped", criterion_id: "SEC-01", surface: "web", signal: "s", commit: "c" }] }), ctx(PW))],
      ["POST live", () => api.LIVE(jsonReq(url(PW, "/live"), "POST", { entries: [{ node_id: "V-a", platform: "web" }] }), ctx(PW))],
      ["POST screenshots", () => api.SCREENSHOTS(jsonReq(url(PW, "/screenshots"), "POST", { entries: [{ node_id: "V-a", platform: "web", url: "https://example.com/a.png", commit: "abc1234" }] }), ctx(PW))],
      ["POST weighing/events", () => api.WEIGHING_EVENTS(jsonReq(url(PW, "/weighing/events"), "POST", { events: [{ type: "weighing.assessment.recorded", subject: "AC-w", criterion: "connects", level: 3, confidence: 2, evidence: "the title says so" }] }), ctx(PW))],
      ["GET repos", () => api.GET_REPOS(new Request(url(PW, "/repos")), ctx(PW))],
      ["POST repos", () => api.LINK_REPO(jsonReq(url(PW, "/repos"), "POST", { repo_full_name: "Acme/app", platform: "web" }), ctx(PW))],
      ["DELETE repos", () => api.UNLINK_REPO(new Request(url(PW, "/repos?repo=Acme/app"), { method: "DELETE" }), ctx(PW))],
    ];
    setSession(sessionFor(WR));
    for (const [name, call] of writeCalls) {
      const res = await call();
      const body = await res.json().catch(() => null);
      check(
        `reader: ${name} is 403 read_only`,
        res.status === 403 && body?.error === "read_only" && body?.message === "This project is shared with you read-only.",
        `${res.status} ${JSON.stringify(body)}`,
      );
    }
    check("reader: after every refused write, version and event count are unchanged", (await state()) === before, `${before} -> ${await state()}`);
    const stillThere = await api.GET_PROJECT(new Request(url(PW)), ctx(PW));
    check("reader: the project is still readable after the refused writes", stillThere.status === 200, String(stillThere.status));

    // A stranger is still a 404 — the guard never turns "not yours" into "read only".
    setSession(sessionFor(WS));
    const strangerWrite = await api.MUTATE(
      jsonReq(url(PW, "/mutations"), "POST", { ops: [{ op: "create_node", node: newNode }] }),
      ctx(PW),
    );
    check("stranger: POST mutations is 404, not 403", strangerWrite.status === 404, String(strangerWrite.status));
    const strangerJournal = await api.APPEND_JOURNAL(
      jsonReq(url(PW, "/journal"), "POST", { events: [{ type: "request.filed", title: "x", source_kind: "feedback", verbatim: "y" }] }),
      ctx(PW),
    );
    check("stranger: POST journal is 404, not 403", strangerJournal.status === 404, String(strangerJournal.status));

    // A token the reader minted carries no share: it is a stranger on PW, so 404.
    const WReaderOwner = WReaderIds[0];
    const wToken = await api.tokens.mintToken({
      ownerId: WReaderOwner,
      userId: WR,
      name: "writes-reader-token",
      scopes: ["graph:read", "graph:write"],
    });
    setSession(null);
    const tokenWrite = await api.MUTATE(
      jsonReq(url(PW, "/mutations"), "POST", { ops: [{ op: "create_node", node: newNode }] }, { authorization: `Bearer ${wToken.plaintext}` }),
      ctx(PW),
    );
    check("reader's token: POST mutations on PW is 404 (a token never carries a share)", tokenWrite.status === 404, String(tokenWrite.status));
    check("reader's token: the refused write moved nothing", (await state()) === before);

    // The owner still writes.
    setSession(sessionFor(WO));
    const ownerWrite = await api.MUTATE(
      jsonReq(url(PW, "/mutations"), "POST", { ops: [{ op: "create_node", node: newNode }] }),
      ctx(PW),
    );
    check("owner: POST mutations on PW is still 200", ownerWrite.status === 200, String(ownerWrite.status));
    check("owner: the write moved the state", (await state()) !== before);

    // --- share management: invite by GitHub username, revoke, access -------
    const users = api.users;
    const normOk = [
      ["@ShareReader ", "ShareReader"],
      ["  octocat", "octocat"],
      ["a-b", "a-b"],
      ["a", "a"],
    ];
    for (const [raw, want] of normOk) {
      check(`normalizeGithubLogin(${JSON.stringify(raw)}) is ${want}`, users.normalizeGithubLogin(raw) === want, String(users.normalizeGithubLogin(raw)));
    }
    for (const raw of ["bad login!", "", "@", "-a", "a-", "a--b", "a".repeat(40), "@@a", "a b"]) {
      check(`normalizeGithubLogin(${JSON.stringify(raw)}) is null`, users.normalizeGithubLogin(raw) === null, String(users.normalizeGithubLogin(raw)));
    }

    const realFetch = globalThis.fetch;
    const GH = {
      sharereader: { id: 9200002, login: "ShareReader", type: "User" },
      shareowner: { id: 9200001, login: "ShareOwner", type: "User" },
      someorg: { id: 9200050, login: "SomeOrg", type: "Organization" },
    };
    // A token the stub treats as revoked: an Authorization carrying it answers 401.
    const REVOKED = "gho_revoked";
    const fetchCalls = [];
    globalThis.fetch = async (input, init) => {
      const u = String(input);
      fetchCalls.push({ url: u, init });
      const login = decodeURIComponent(u.split("/users/")[1] ?? "").toLowerCase();
      if (login === "boom") throw new Error("network down");
      if (init?.headers?.Authorization === `Bearer ${REVOKED}`) {
        return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
      }
      const hit = GH[login];
      if (!hit) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      return new Response(JSON.stringify(hit), { status: 200 });
    };
    try {
      const lookupHit = await users.lookupGithubUser("ShareReader");
      check("lookupGithubUser resolves a login to GitHub's id and casing", lookupHit.ok === true && lookupHit.id === "9200002" && lookupHit.login === "ShareReader", JSON.stringify(lookupHit));
      const lastCall = fetchCalls[fetchCalls.length - 1];
      check("lookupGithubUser hits api.github.com/users/{login}", lastCall.url === "https://api.github.com/users/ShareReader", lastCall.url);
      check(
        "lookupGithubUser sends the Accept and User-Agent headers",
        lastCall.init.headers.Accept === "application/vnd.github+json" && lastCall.init.headers["User-Agent"] === "arkaik",
        JSON.stringify(lastCall.init.headers),
      );
      check("lookupGithubUser sends no Authorization without GITHUB_TOKEN", !("Authorization" in lastCall.init.headers));
      process.env.GITHUB_TOKEN = "tok-test";
      await users.lookupGithubUser("ShareReader");
      check("lookupGithubUser sends a bearer when GITHUB_TOKEN is set", fetchCalls[fetchCalls.length - 1].init.headers.Authorization === "Bearer tok-test");
      delete process.env.GITHUB_TOKEN;
      const lookup404 = await users.lookupGithubUser("nobody");
      check("lookupGithubUser maps 404 to not_found", lookup404.ok === false && lookup404.reason === "not_found", JSON.stringify(lookup404));
      const lookupNet = await users.lookupGithubUser("boom");
      check("lookupGithubUser maps a network error to unavailable", lookupNet.ok === false && lookupNet.reason === "unavailable", JSON.stringify(lookupNet));
      const lookup500 = await users.lookupGithubUser("x", { fetchImpl: async () => new Response("", { status: 503 }) });
      check("lookupGithubUser maps a non-404 failure to unavailable", lookup500.ok === false && lookup500.reason === "unavailable", JSON.stringify(lookup500));
      // A hung GitHub must not hang the invite: the lookup hands fetch a timeout signal,
      // and the abort it raises lands as `unavailable` like any other failed fetch.
      let seenSignal;
      const lookupAbort = await users.lookupGithubUser("hung", {
        fetchImpl: async (_url, init) => {
          seenSignal = init.signal;
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        },
      });
      check("lookupGithubUser passes an AbortSignal to fetch", seenSignal instanceof AbortSignal && !seenSignal.aborted, String(seenSignal));
      check("lookupGithubUser maps a timed-out fetch to unavailable", lookupAbort.ok === false && lookupAbort.reason === "unavailable", JSON.stringify(lookupAbort));

      // An organization cannot sign in to read a share: it answers as no such user.
      const lookupOrg = await users.lookupGithubUser("SomeOrg");
      check("lookupGithubUser maps an organization (type !== User) to not_found", lookupOrg.ok === false && lookupOrg.reason === "not_found", JSON.stringify(lookupOrg));

      // Authentication: the inviting owner's own GitHub token first, then GITHUB_TOKEN, then none.
      const TK = await seedUser(client, "token-owner");
      await client.query(
        `insert into accounts ("userId", type, provider, "providerAccountId", access_token)
         values ($1, 'oauth', 'github', '9200060', 'gho_owner_token')`,
        [TK],
      );
      const NT = await seedUser(client, "no-token-owner");
      await client.query(
        `insert into accounts ("userId", type, provider, "providerAccountId")
         values ($1, 'oauth', 'github', '9200061')`,
        [NT],
      );
      const RV = await seedUser(client, "revoked-owner");
      await client.query(
        `insert into accounts ("userId", type, provider, "providerAccountId", access_token)
         values ($1, 'oauth', 'github', '9200062', $2)`,
        [RV, REVOKED],
      );
      const authOf = () => fetchCalls[fetchCalls.length - 1].init.headers.Authorization;
      process.env.GITHUB_TOKEN = "tok-fallback";
      const withOwnerToken = await users.lookupGithubUser("ShareReader", { ownerUserId: TK });
      check("lookupGithubUser authenticates with the owner's GitHub token when they have one (over GITHUB_TOKEN)", withOwnerToken.ok === true && authOf() === "Bearer gho_owner_token", String(authOf()));
      await users.lookupGithubUser("ShareReader", { ownerUserId: NT });
      check("lookupGithubUser falls back to GITHUB_TOKEN when the owner has no stored token", authOf() === "Bearer tok-fallback", String(authOf()));
      delete process.env.GITHUB_TOKEN;
      await users.lookupGithubUser("ShareReader", { ownerUserId: NT });
      check("lookupGithubUser goes unauthenticated with neither token", authOf() === undefined, String(authOf()));
      const callsBefore = fetchCalls.length;
      const afterRevoked = await users.lookupGithubUser("ShareReader", { ownerUserId: RV });
      const retried = fetchCalls.slice(callsBefore);
      check(
        "lookupGithubUser retries once unauthenticated when the owner's token answers 401",
        afterRevoked.ok === true && retried.length === 2 &&
          retried[0].init.headers.Authorization === `Bearer ${REVOKED}` && !("Authorization" in retried[1].init.headers),
        `${JSON.stringify(afterRevoked)} calls=${retried.length}`,
      );
      check("lookupGithubUser never returns the token", !JSON.stringify(withOwnerToken).includes("gho_") && !JSON.stringify(afterRevoked).includes("gho_"));

      const SO = await seedUser(client, "owner");
      const SR = await seedUser(client, "reader");
      const SX = await seedUser(client, "stranger");
      for (const u of [SO, SR, SX]) await owners.resolveOwnerIds(u);
      await client.query(
        `insert into accounts ("userId", type, provider, "providerAccountId")
         values ($1, 'oauth', 'github', '9200001'), ($2, 'oauth', 'github', '9200002')`,
        [SO, SR],
      );
      const SP = await createFor(SO);
      const sharesUrl = (id, tail = "") => `${ORIGIN}/api/graph/projects/${id}/shares${tail}`;
      const accessUrl = (id) => `${ORIGIN}/api/graph/projects/${id}/access`;
      const post = (login, id = SP) => api.POST_SHARE(jsonReq(sharesUrl(id), "POST", { login }), ctx(id));
      const json = async (res) => res.json().catch(() => null);

      setSession(sessionFor(SO));
      const listEmpty = await api.GET_SHARES(new Request(sharesUrl(SP)), ctx(SP));
      check("shares: owner GET starts empty", listEmpty.status === 200 && (await json(listEmpty)).shares.length === 0);

      const invite = await post("@ShareReader ");
      const inviteBody = await json(invite);
      check("shares: POST {login:'@ShareReader '} is 201", invite.status === 201, `${invite.status} ${JSON.stringify(inviteBody)}`);
      check(
        "shares: the share is keyed on GitHub's id and carries GitHub's casing",
        inviteBody?.share?.providerAccountId === "9200002" && inviteBody.share.login === "ShareReader",
        JSON.stringify(inviteBody),
      );
      const reinvite = await post("sharereader");
      check("shares: POST {login:'sharereader'} resolves to the same share, 200", reinvite.status === 200, String(reinvite.status));
      check("shares: the re-invite returned the same share", (await json(reinvite))?.share?.providerAccountId === "9200002");
      const upper = await post("SHAREREADER");
      check("shares: POST {login:'SHAREREADER'} is idempotent too, 200", upper.status === 200, String(upper.status));
      const listOne = await json(await api.GET_SHARES(new Request(sharesUrl(SP)), ctx(SP)));
      check("shares: GET lists exactly one share", listOne.shares.length === 1 && listOne.shares[0].providerAccountId === "9200002", JSON.stringify(listOne));

      const unknown = await post("nobody");
      check("shares: an unknown login is 404 unknown_github_user", unknown.status === 404 && (await json(unknown))?.error === "unknown_github_user", String(unknown.status));
      const org = await post("someorg");
      check("shares: an organization's login is 404 unknown_github_user", org.status === 404 && (await json(org))?.error === "unknown_github_user", String(org.status));
      // The route threads the inviting owner: their stored GitHub token authenticates the lookup.
      await client.query(`update accounts set access_token = 'gho_route_owner' where "userId" = $1 and provider = 'github'`, [SO]);
      const viaOwnerToken = await post("nobody");
      check(
        "shares: the invite looks the login up with the inviting owner's GitHub token",
        viaOwnerToken.status === 404 && fetchCalls[fetchCalls.length - 1].init.headers.Authorization === "Bearer gho_route_owner",
        String(fetchCalls[fetchCalls.length - 1].init.headers.Authorization),
      );
      const viaOwnerBody = JSON.stringify(await json(viaOwnerToken));
      check("shares: the token never appears in the response", !viaOwnerBody.includes("gho_route_owner"), viaOwnerBody);
      await client.query(`update accounts set access_token = null where "userId" = $1 and provider = 'github'`, [SO]);
      const boom = await post("boom");
      check("shares: a GitHub outage is 502 github_unavailable", boom.status === 502 && (await json(boom))?.error === "github_unavailable", String(boom.status));
      const bad = await post("bad login!");
      check("shares: a malformed login is 400 invalid_login", bad.status === 400 && (await json(bad))?.error === "invalid_login", String(bad.status));
      const notString = await api.POST_SHARE(jsonReq(sharesUrl(SP), "POST", { login: 5 }), ctx(SP));
      check("shares: a non-string login is 400 invalid_login", notString.status === 400 && (await json(notString))?.error === "invalid_login", String(notString.status));
      const noBody = await api.POST_SHARE(new Request(sharesUrl(SP), { method: "POST", body: "{nope", headers: { "content-type": "application/json" } }), ctx(SP));
      check("shares: an unparsable body is 400 invalid_json", noBody.status === 400 && (await json(noBody))?.error === "invalid_json", String(noBody.status));
      const self = await post("shareowner");
      check("shares: the owner's own login is 400 cannot_share_with_self", self.status === 400 && (await json(self))?.error === "cannot_share_with_self", String(self.status));

      // The cap: fill the project to 25 directly, then a distinct invite is 409.
      const SP2 = await createFor(SO);
      for (let i = 1; i <= 25; i++) {
        await shares.addShare({ projectId: SP2, providerAccountId: String(9300000 + i), login: `cap${i}`, invitedBy: SO });
      }
      GH.latecomer = { id: 9200777, login: "Latecomer", type: "User" };
      const full = await post("latecomer", SP2);
      check("shares: a 26th distinct invite is 409 share_limit", full.status === 409 && (await json(full))?.error === "share_limit", String(full.status));

      // Reader, stranger, token.
      setSession(sessionFor(SR));
      const rGet = await api.GET_SHARES(new Request(sharesUrl(SP)), ctx(SP));
      const rGetBody = await json(rGet);
      check("shares: the reader's GET is 403 read_only", rGet.status === 403 && rGetBody?.error === "read_only" && rGetBody.message === "This project is shared with you read-only.", `${rGet.status} ${JSON.stringify(rGetBody)}`);
      const rPost = await post("latecomer");
      check("shares: the reader's POST is 403 read_only", rPost.status === 403 && (await json(rPost))?.error === "read_only", String(rPost.status));
      const rDel = await api.DELETE_SHARE(new Request(sharesUrl(SP, "?account=9200002"), { method: "DELETE" }), ctx(SP));
      check("shares: the reader's DELETE is 403 read_only", rDel.status === 403 && (await json(rDel))?.error === "read_only", String(rDel.status));
      check("shares: the reader's refused POST stored nothing", (await shares.listShares(SP)).length === 1);

      setSession(sessionFor(SX));
      const xGet = await api.GET_SHARES(new Request(sharesUrl(SP)), ctx(SP));
      check("shares: a stranger's GET is 404", xGet.status === 404, String(xGet.status));
      const xPost = await post("latecomer");
      check("shares: a stranger's POST is 404", xPost.status === 404, String(xPost.status));
      const xDel = await api.DELETE_SHARE(new Request(sharesUrl(SP, "?account=9200002"), { method: "DELETE" }), ctx(SP));
      check("shares: a stranger's DELETE is 404", xDel.status === 404, String(xDel.status));
      check("shares: a stranger's refused calls changed nothing", (await shares.listShares(SP)).length === 1);

      const SOOwner = (await owners.resolveOwnerIds(SO))[0];
      const ownerToken = await api.tokens.mintToken({
        ownerId: SOOwner,
        userId: SO,
        name: "shares-owner-token",
        scopes: ["graph:read", "graph:write"],
      });
      const bearer = { authorization: `Bearer ${ownerToken.plaintext}` };
      setSession(null);
      const tGet = await api.GET_SHARES(new Request(sharesUrl(SP), { headers: bearer }), ctx(SP));
      check("shares: the owner's own token GET is 403 session_required", tGet.status === 403 && (await json(tGet))?.error === "session_required", String(tGet.status));
      const tPost = await api.POST_SHARE(jsonReq(sharesUrl(SP), "POST", { login: "latecomer" }, bearer), ctx(SP));
      check("shares: the owner's own token POST is 403 session_required", tPost.status === 403 && (await json(tPost))?.error === "session_required", String(tPost.status));
      const tDel = await api.DELETE_SHARE(new Request(sharesUrl(SP, "?account=9200002"), { method: "DELETE", headers: bearer }), ctx(SP));
      check("shares: the owner's own token DELETE is 403 session_required", tDel.status === 403 && (await json(tDel))?.error === "session_required", String(tDel.status));
      const tAccess = await api.GET_ACCESS(new Request(accessUrl(SP), { headers: bearer }), ctx(SP));
      check("access: a graph:read token on the owner's project is 200 owner", tAccess.status === 200 && (await json(tAccess))?.access === "owner", String(tAccess.status));
      const noAuth = await api.GET_SHARES(new Request(sharesUrl(SP)), ctx(SP));
      check("shares: no credentials is 401", noAuth.status === 401, String(noAuth.status));

      // The access route.
      setSession(sessionFor(SO));
      const aOwner = await api.GET_ACCESS(new Request(accessUrl(SP)), ctx(SP));
      const aOwnerBody = await json(aOwner);
      check("access: the owner is {access:'owner'} with no sharedBy", aOwner.status === 200 && aOwnerBody?.access === "owner" && !("sharedBy" in aOwnerBody), JSON.stringify(aOwnerBody));
      setSession(sessionFor(SR));
      const aReader = await api.GET_ACCESS(new Request(accessUrl(SP)), ctx(SP));
      check("access: the reader is {access:'viewer', sharedBy:'sharetest owner'}", aReader.status === 200 && JSON.stringify(await json(aReader)) === JSON.stringify({ access: "viewer", sharedBy: "sharetest owner" }));
      setSession(sessionFor(SX));
      const aStranger = await api.GET_ACCESS(new Request(accessUrl(SP)), ctx(SP));
      check("access: a stranger is 404", aStranger.status === 404, String(aStranger.status));
      await client.query(`update users set name = '' where id = $1`, [SO]);
      setSession(sessionFor(SR));
      const aAnon = await json(await api.GET_ACCESS(new Request(accessUrl(SP)), ctx(SP)));
      check("access: an inviter with no name reads as 'another Arkaik user'", aAnon?.sharedBy === "another Arkaik user", JSON.stringify(aAnon));

      // Revocation is immediate.
      setSession(sessionFor(SO));
      const delMissing = await api.DELETE_SHARE(new Request(sharesUrl(SP, "?account=424242"), { method: "DELETE" }), ctx(SP));
      check("shares: DELETE of a non-share is 404 not_found", delMissing.status === 404 && (await json(delMissing))?.error === "not_found", String(delMissing.status));
      const delNoParam = await api.DELETE_SHARE(new Request(sharesUrl(SP), { method: "DELETE" }), ctx(SP));
      check("shares: DELETE without ?account is 400", delNoParam.status === 400, String(delNoParam.status));
      const del = await api.DELETE_SHARE(new Request(sharesUrl(SP, "?account=9200002"), { method: "DELETE" }), ctx(SP));
      check("shares: the owner's DELETE is 204", del.status === 204, String(del.status));
      setSession(sessionFor(SR));
      const afterRevoke = await api.GET_PROJECT(new Request(url(SP)), ctx(SP));
      check("shares: after DELETE the reader's GET project is 404 (revocation is immediate)", afterRevoke.status === 404, String(afterRevoke.status));
      const afterAccess = await api.GET_ACCESS(new Request(accessUrl(SP)), ctx(SP));
      check("access: after DELETE the former reader's access is 404", afterAccess.status === 404, String(afterAccess.status));
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.GITHUB_TOKEN;
    }

    // --- source gate: every write handler carries the guard -----------------
    // A new write route that forgets `refuseReaderWrite(` would be a hole in
    // read-only sharing, so this walks the TypeScript AST of every route.
    const projectsDir = path.join(__dirname, "..", "..", "app", "api", "graph", "projects");
    const routeFiles = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === "route.ts") routeFiles.push(full);
      }
    };
    walk(projectsDir);
    const rel = (f) => path.relative(path.join(__dirname, "..", ".."), f).split(path.sep).join("/");
    // create has no project yet; the shares route (owner-only, session-only) has its own check.
    const ALLOW = new Set([
      "app/api/graph/projects/route.ts:POST",
      "app/api/graph/projects/[projectId]/shares/route.ts:POST",
      "app/api/graph/projects/[projectId]/shares/route.ts:DELETE",
    ]);
    const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
    const gated = [];
    const unguarded = [];
    const uninspectable = [];
    const exported = (node) => node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const callsGuard = (body) => {
      let calls = false;
      const visit = (n) => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "refuseReaderWrite") calls = true;
        ts.forEachChild(n, visit);
      };
      visit(body);
      return calls;
    };
    for (const file of routeFiles) {
      const sf = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.ES2020, true);
      // Every exported write verb must be a shape this gate can read: a
      // function declaration, or `export const X = <function | arrow>`. Anything
      // else (`export { POST } from`, `export const POST = wrap(...)`, an
      // aliased re-export) is refused outright rather than skipped, so a write
      // handler can never slip past the walk unexamined.
      const inspect = (verb, body) => {
        const id = `${rel(file)}:${verb}`;
        if (ALLOW.has(id)) return;
        if (!body) return void uninspectable.push(id);
        gated.push(id);
        if (!callsGuard(body)) unguarded.push(id);
      };
      sf.forEachChild((node) => {
        if (ts.isFunctionDeclaration(node) && node.name && WRITE_METHODS.has(node.name.text) && exported(node)) {
          inspect(node.name.text, node.body);
        } else if (ts.isVariableStatement(node) && exported(node)) {
          for (const decl of node.declarationList.declarations) {
            if (!ts.isIdentifier(decl.name) || !WRITE_METHODS.has(decl.name.text)) continue;
            const init = decl.initializer;
            const fn = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ? init : null;
            inspect(decl.name.text, fn?.body);
          }
        } else if (ts.isExportDeclaration(node)) {
          // `export { POST } ...` / `export * from ...` — nothing to read here.
          const names = node.exportClause && ts.isNamedExports(node.exportClause)
            ? node.exportClause.elements.map((e) => e.name.text)
            : null;
          if (names === null) uninspectable.push(`${rel(file)}:export *`);
          else for (const n of names) if (WRITE_METHODS.has(n)) uninspectable.push(`${rel(file)}:${n}`);
        }
      });
    }
    check("source gate: no write-verb export is uninspectable", uninspectable.length === 0, `cannot inspect ${uninspectable.join(", ")}`);
    check("source gate: the walk found the write handlers (not vacuous)", gated.length >= 11, `found ${gated.length}: ${gated.join(", ")}`);
    check("source gate: every write handler calls refuseReaderWrite()", unguarded.length === 0, `missing in ${unguarded.join(", ")}`);

  } finally {
    await cleanup(client);
    await client.end();
  }

  if (failures > 0) {
    console.log(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll project-sharing checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
