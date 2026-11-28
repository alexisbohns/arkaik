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
