import "server-only";

import { Socket } from "node:net";
import { checkServerIdentity, type PeerCertificate } from "node:tls";

import { Client, Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

/**
 * Server-only Postgres access for the arkaik services surface
 * (docs/spec/services.md § Backend — Decision Record).
 *
 * Driver choice: `pg` (node-postgres) — the same driver the migration runner
 * uses. It speaks the standard Postgres wire protocol, so it works unchanged
 * against Neon's pooled connection on Vercel, the CI Postgres service
 * container, and any self-hosted Postgres (Inkognito). `@neondatabase/serverless`
 * would shave cold-start latency on Vercel but ties the code to a WebSocket/HTTP
 * endpoint, which the "runs on any Postgres" self-hosting promise forbids.
 *
 * The pool is created lazily and DATABASE_URL is read at call time, never at
 * module import. This is what lets the local-first app build and boot with every
 * services env var unset: nothing here runs until a route handler issues a query.
 */

/** True when the services surface has a database configured. */
export function servicesConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

/**
 * 503 for when `DATABASE_URL` is unset: the local-first app still builds and
 * serves, and the client gets a clear, non-crashing signal that hosted services
 * are absent on this deployment (docs/spec/services.md § Backend — env vars).
 *
 * `service` names the surface in the message ("Publik", "Synk", "Tokens"), which
 * is the only way the per-service copies of this helper ever differed.
 */
export function servicesUnavailable(service: string): Response {
  return Response.json(
    {
      error: "services_unavailable",
      message: `arkaik services (${service}) are not configured on this deployment.`,
    },
    { status: 503 },
  );
}

/**
 * Maximum request body, in bytes, for every route that accepts a bundle-shaped
 * payload (docs/spec/services.md § Publik → "Size cap 5 MB").
 *
 * It lives here, beside {@link servicesUnavailable}, for exactly that helper's
 * reason: the number used to be re-declared per route, and three of the routes
 * that parse a bundle (`POST …/mutations`, `PATCH …/{projectId}`, `PUT
 * /api/synk/projects/{id}`) had drifted to no cap at all — which made it
 * possible to grow a hosted snapshot past a ceiling the capped import/restore
 * endpoints still enforce, so the project could no longer round-trip through
 * its own export. One definition is the only shape in which they cannot drift
 * apart again.
 *
 * `/api/github/webhook` keeps its own, smaller cap on purpose: its body is a
 * delivery payload, not a bundle, so the two numbers describe different things
 * and sharing one would only couple them.
 */
export const MAX_BUNDLE_BYTES = 5 * 1024 * 1024;

const SSL_PARAMS = ["ssl", "sslmode", "sslrootcert", "sslcert", "sslkey", "sslpassword", "uselibpqcompat"];

/**
 * The `pg` config for a connection string, with TLS pinned to the private CA in
 * DATABASE_CA_CERT when one is set. TypeScript twin of db/pg-config.js — read
 * the reasoning there; tests/services/pg-config.test.js holds the two to the
 * same behaviour. In short: without the variable the string passes through
 * untouched (Neon, CI, localhost); with it, the URL's ssl parameters are
 * stripped (node-postgres would let them override `ssl`) and the connection
 * verifies the server against that CA only, its identity checked against the
 * URL's host (an IP included) — never `rejectUnauthorized: false`.
 */
export function pgConfig(
  connectionString: string,
  env: Record<string, string | undefined> = process.env,
): {
  connectionString: string;
  ssl?: {
    ca: string;
    rejectUnauthorized: true;
    checkServerIdentity: (servername: string, cert: PeerCertificate) => Error | undefined;
  };
} {
  const caRaw = env.DATABASE_CA_CERT;
  if (!caRaw || !caRaw.trim()) return { connectionString };
  const ca = caRaw.trim().replace(/\\n/g, "\n");
  if (!ca.includes("-----BEGIN CERTIFICATE-----")) {
    throw new Error(
      "DATABASE_CA_CERT must be the CA certificate's PEM text, including the " +
        '"-----BEGIN CERTIFICATE-----" and "-----END CERTIFICATE-----" lines ' +
        "(literal \\n escapes are accepted; a base64-encoded copy is not).",
    );
  }
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("DATABASE_URL must be a postgres:// URL when DATABASE_CA_CERT is set.");
  }
  for (const name of SSL_PARAMS) url.searchParams.delete(name);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return {
    connectionString: url.toString(),
    ssl: {
      ca: `${ca}\n`,
      rejectUnauthorized: true,
      // No SNI for an IP host means Node would check against "localhost".
      checkServerIdentity: (_servername, cert) => checkServerIdentity(host, cert),
    },
  };
}

let pool: Pool | undefined;

/**
 * The lazily-created singleton connection pool. Exported so the Auth.js Postgres
 * adapter (auth.ts) can share the same pool instead of opening a second one.
 * DATABASE_URL is still read here at call time, never at import — the adapter is
 * only constructed inside NextAuth's lazy config, which runs on request, so the
 * local-first app boots untouched with services env vars unset.
 */
export function getPool(): Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        "DATABASE_URL is not set. arkaik services (Publik/Synk) require a Postgres " +
          "connection; the local-first app runs without one. See .env.example.",
      );
    }
    pool = new Pool(pgConfig(connectionString));
  }
  return pool;
}

/**
 * Run a parameterized query. Callers MUST pass values through `params` (never
 * interpolate into `text`) — parameterized queries are the only SQL path the
 * services spec permits (§ Security & Privacy).
 */
export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: readonly unknown[],
): Promise<QueryResult<T>> {
  return getPool().query<T>(text, params as unknown[] | undefined);
}

/**
 * One parameterized query that gives up after `timeoutMs`, from opening the
 * connection to the last row: it rejects with "the database did not answer
 * within N ms" and destroys its socket. A database that accepts the connection
 * and never answers otherwise hangs the request for good, since the pool sets
 * no connection, statement or query timeout.
 *
 * It runs on a connection of its own, not the pool's, so an abandoned query
 * leaves no pool slot waiting on a dead socket. That costs a connection per
 * call: use it for a rare read (the Arkademy's library, cached for an hour in
 * production), never on a hot path. `query`, `withTransaction` and the Auth.js
 * adapter keep the pool's behaviour, waiting as long as it takes: a deadline
 * there would turn a Neon cold start into a failed sign-in or a lost write.
 */
export async function queryWithin<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: readonly unknown[] | undefined,
  timeoutMs: number,
): Promise<QueryResult<T>> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set.");
  // Our own socket, so the deadline can destroy it: `client.end()` only
  // half-closes, and a server that never reads never closes its side.
  const socket = new Socket();
  const client = new Client({ ...pgConfig(connectionString), stream: () => socket });
  // A socket error after the deadline has no caller left to tell.
  client.on("error", () => {});
  const work = client.connect().then(() => client.query<T>(text, params as unknown[] | undefined));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let late = false;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      late = true;
      reject(new Error(`the database did not answer within ${timeoutMs} ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
    work.catch(() => {});
    if (late) socket.destroy();
    else client.end().catch(() => {});
  }
}

/**
 * Whether the database answers a `select 1` within `timeoutMs`. False — never a
 * throw — when DATABASE_URL is unset, the connection is refused, the provider
 * rejects it (Neon's quota answers `53000`), or it simply hangs.
 *
 * Only for diagnosing a failure that has already happened (the sign-in error
 * page, app/auth/error/page.tsx). Do not put it on a hot path such as
 * /api/auth/status: that is polled on every app load, and a probe there would
 * keep a scale-to-zero database awake for nothing.
 */
export async function databaseReachable(timeoutMs = 3000): Promise<boolean> {
  if (!servicesConfigured()) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const probe = query("select 1").then(
    () => true,
    () => false,
  );
  try {
    return await Promise.race([probe, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run `fn` inside a single transaction on one checked-out connection, committing
 * on return and rolling back on throw. The client is always released, including
 * when the rollback itself fails.
 *
 * Why this exists rather than `query()` calls wrapped in begin/commit: `query()`
 * checks a connection out of the pool per statement, so consecutive calls can
 * land on *different* connections — which would silently scatter the statements
 * across transactions. Anything needing atomicity, or a lock that must outlive a
 * single statement (`select … for update`), MUST go through here.
 *
 * The callback receives the client; use `client.query(...)` for every statement
 * inside it. Values still go through $-params, never interpolation
 * (docs/spec/services.md § Security & Privacy).
 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Namespaces for the transaction-scoped advisory locks this codebase takes
 * (`select pg_advisory_xact_lock($namespace, $key)`).
 *
 * Postgres keeps ONE advisory-lock key space per database, so two subsystems
 * that each key a lock on, say, a user id would serialize against each other
 * for no reason — a contention bug that looks fine in a single-feature test and
 * only shows up under mixed production traffic. The two-key form takes a
 * namespace plus a key; listing every namespace here, once, is what stops a new
 * one from silently reusing a value. The numbers are arbitrary (ASCII of a
 * four-letter tag) and only have to be distinct and stable.
 *
 * Why these sites use an advisory lock at all rather than `select … for
 * update`: each guards a count-then-write where the thing being counted may not
 * exist yet (a user's first backup, an owner's first project, an IP's first
 * request in the window). `for update` locks the rows a query RETURNS, which
 * for an empty result is nothing at all — precisely the case the check-then-act
 * race lives in. `_xact_` scopes the lock to the surrounding transaction, so
 * the commit or the rollback releases it and there is no unlock path to forget.
 */
export const ADVISORY_LOCK = {
  /** One user's Synk backup writes (lib/services/synk.ts → putBackup). */
  synkUser: 0x53594e4b,
  /** One owner's hosted-project creates (lib/services/graph/store.ts → createProject). */
  graphOwner: 0x47525048,
  /** One (action, ip_hash) throttle bucket (lib/services/publik.ts → checkRateLimit). */
  publikRateLimit: 0x50424c4b,
  /** One project's share invites (lib/services/graph/shares.ts → addShare). */
  graphShares: 0x53484152,
} as const;

/**
 * The caller's tier from `users.tier`, defaulting to the safe floor.
 *
 * Lives here rather than in lib/services/limits.ts — which owns the tier →
 * limits tables and would be the obvious home — because that module is
 * deliberately database-free, which is what lets the hosted-restore rules be
 * tested in CI's fast, Postgres-less job (tests/services/load-graph-restore.js
 * asserts exactly that). The lookup is one statement, and both consumers
 * (lib/services/synk.ts, lib/services/graph/store.ts) already import this
 * module; they re-export it, so neither service's surface changes. Before this
 * they held byte-identical copies.
 *
 * The 'synk' fallback is the safe floor: a missing row (which should not happen
 * for a valid caller) must never resolve to more than the free allowance —
 * `getLimitsForTier` applies the same rule to an unrecognized value.
 */
export async function getUserTier(userId: number): Promise<string> {
  const { rows } = await query<{ tier: string }>(`select tier from users where id = $1`, [userId]);
  return rows[0]?.tier ?? "synk";
}
