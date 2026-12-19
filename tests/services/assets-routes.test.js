#!/usr/bin/env node

/**
 * The two hosted asset routes (spec 2026-12-19): POST …/assets uploads into the
 * private bucket, GET …/assets/{assetId} streams it back only to a caller who
 * may read the project. The bucket is an in-memory fake; every gate is real.
 */

const crypto = require("crypto");
const { loadAssetRoutes } = require("./load-assets");
const { upload, read, bucketModule, auth, db, store } = loadAssetRoutes();

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`PASS: ${name}`);
  else { failures++; console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`); }
}

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 1, 2, 3]);
const HASH = crypto.createHash("sha256").update(PNG).digest("hex");
const ID = `${HASH}.png`;
const ORIGIN = "https://arkaik.test";

const objects = new Map();
let bucketCalls = 0;
const fakeBucket = {
  async put(key, bytes, contentType) { bucketCalls++; objects.set(key, { bytes: Uint8Array.from(bytes), contentType }); },
  async get(key) {
    bucketCalls++;
    const o = objects.get(key);
    // The bucket's own content-type is deliberately wrong: the route must not trust it.
    return o ? new Response(o.bytes, { status: 200, headers: { "content-type": "text/html" } }) : null;
  },
};
let bucket = fakeBucket;
bucketModule.getAssetBucket = () => bucket;

const owner = { userId: 1, ownerIds: ["o1"], githubAccountId: "gh-1", scopes: ["graph:read", "graph:write"], via: "session" };
const viewer = { userId: 2, ownerIds: ["o2"], githubAccountId: "gh-2", scopes: ["graph:read", "graph:write"], via: "session" };
const ciToken = { userId: 1, ownerIds: ["o1"], githubAccountId: null, scopes: ["screenshot:append"], via: "token" };
const readToken = { userId: 1, ownerIds: ["o1"], githubAccountId: null, scopes: ["graph:read"], via: "token" };

/** projectAccess stub keyed by project: who is what. */
function as(caller) {
  auth.caller = caller;
  if (caller === owner || caller === ciToken || caller === readToken) store.access = { p1: "owner" };
  else if (caller === viewer) store.access = { p1: "viewer" };
  else store.access = {};
}

const params = (projectId, assetId) => ({ params: Promise.resolve(assetId ? { projectId, assetId } : { projectId }) });
const post = (body, headers = {}) =>
  upload.POST(new Request(`${ORIGIN}/api/graph/projects/p1/assets`, { method: "POST", body, headers: { "content-type": "image/png", ...headers } }), params("p1"));
const get = (assetId, headers = {}) => read.GET(new Request(`${ORIGIN}/api/graph/projects/p1/assets/${assetId}`, { headers }), params("p1", assetId));

async function main() {
  // --- POST ------------------------------------------------------------------
  as(owner);
  let res = await post(PNG);
  let body = await res.json();
  check("post ok → 201", res.status === 201, `${res.status} ${JSON.stringify(body)}`);
  check("post answers the id", body.id === ID, body.id);
  check("post answers the authenticated url on this origin", body.url === `${ORIGIN}/api/graph/projects/p1/assets/${ID}`, body.url);
  check("post answers bytes and content type", body.bytes === PNG.length && body.content_type === "image/png");
  check("post stored under the project's key", objects.has(`projects/p1/${ID}`) && objects.get(`projects/p1/${ID}`).contentType === "image/png");

  as(ciToken);
  res = await post(PNG);
  check("post with screenshot:append → 201", res.status === 201);

  as(readToken);
  res = await post(PNG);
  body = await res.json();
  check("post no scope → 403 insufficient_scope", res.status === 403 && body.error === "insufficient_scope" && body.required === "screenshot:append");

  as(viewer);
  res = await post(PNG);
  body = await res.json();
  check("post viewer → 403 read_only", res.status === 403 && body.error === "read_only");

  as({ ...owner, githubAccountId: "gh-9", ownerIds: ["o9"] });
  store.access = {};
  res = await post(PNG);
  check("post stranger → 404", res.status === 404);

  as(null);
  auth.caller = null;
  res = await post(PNG);
  check("post anonymous → 401", res.status === 401);

  as(owner);
  bucketCalls = 0;
  res = await post(PNG, { "content-length": String(4 * 1024 * 1024 + 1) });
  check("post too large (declared) → 413 before reading", res.status === 413 && bucketCalls === 0);
  const big = new Uint8Array(4 * 1024 * 1024 + 1);
  big.set(PNG);
  res = await post(big);
  check("post too large (actual) → 413", res.status === 413 && bucketCalls === 0);

  res = await post(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
  body = await res.json();
  check("post svg claiming image/png → 415, never stored", res.status === 415 && body.error === "unsupported_media_type" && bucketCalls === 0);

  res = await post(new Uint8Array(0));
  check("post empty → 415", res.status === 415);

  bucket = null;
  res = await post(PNG);
  body = await res.json();
  check("post unconfigured bucket → 503 assets_unavailable", res.status === 503 && body.error === "assets_unavailable");
  bucket = fakeBucket;

  db.configured = false;
  res = await post(PNG);
  check("post without services → 503", res.status === 503);
  db.configured = true;

  bucket = { ...fakeBucket, put: async () => { throw new Error("boom"); } };
  res = await post(PNG);
  check("post bucket failure → 502", res.status === 502);
  bucket = fakeBucket;

  // --- GET -------------------------------------------------------------------
  as(owner);
  res = await get(ID);
  const got = new Uint8Array(await res.arrayBuffer());
  check("get owner → 200", res.status === 200, String(res.status));
  check("get returns the bytes", got.length === PNG.length && got.every((b, i) => b === PNG[i]));
  check("get content type comes from the id, not the bucket", res.headers.get("content-type") === "image/png", res.headers.get("content-type"));
  check("get cache is private and immutable", res.headers.get("cache-control") === "private, max-age=31536000, immutable");
  check("get etag is the hash", res.headers.get("etag") === `"${HASH}"`);
  check("get nosniff", res.headers.get("x-content-type-options") === "nosniff");
  check("get csp default-src none", res.headers.get("content-security-policy") === "default-src 'none'");

  as(viewer);
  res = await get(ID);
  check("get viewer → 200", res.status === 200);

  as(readToken);
  res = await get(ID);
  check("get graph:read token → 200", res.status === 200);

  as(ciToken);
  res = await get(ID);
  check("get screenshot:append-only token → 403", res.status === 403);

  as({ ...owner, githubAccountId: "gh-9", ownerIds: ["o9"] });
  store.access = {};
  res = await get(ID);
  const strangerBody = await res.text();
  check("get stranger → 404", res.status === 404);

  as(owner);
  res = await get(`${"0".repeat(64)}.png`);
  check("get missing object → 404, same body as a stranger", res.status === 404 && (await res.text()) === strangerBody);

  auth.caller = null;
  res = await get(ID);
  check("get anonymous → 401", res.status === 401);

  as(owner);
  bucketCalls = 0;
  const bad = ["..%2Fx.png", `${HASH.toUpperCase()}.png`, `${HASH}.svg`, "x.png"];
  let allRefused = true;
  for (const b of bad) { const r = await read.GET(new Request(`${ORIGIN}/x`), params("p1", decodeURIComponent(b))); if (r.status !== 404) allRefused = false; }
  check("get refuses malformed ids without touching the bucket", allRefused && bucketCalls === 0);

  res = await get(ID, { "if-none-match": `"${HASH}"` });
  check("get matching if-none-match → 304", res.status === 304 && res.headers.get("etag") === `"${HASH}"`);

  bucket = null;
  res = await get(ID);
  check("get unconfigured bucket → 503", res.status === 503);
  bucket = { ...fakeBucket, get: async () => { throw new Error("boom"); } };
  res = await get(ID);
  check("get bucket failure → 502", res.status === 502);

  console.log(failures === 0 ? "\nAll asset route tests passed." : `\n${failures} asset route test(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
