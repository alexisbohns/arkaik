/**
 * GitHub username lookup for project sharing: turns what an owner typed into the
 * account a share is keyed on.
 *
 * A share addresses GitHub's numeric account id, never the login, so a rename on
 * GitHub cannot move or break it — the login is resolved here once, at invite
 * time, and the id is what gets stored.
 *
 * One injectable `fetch`, so a test never reaches the real API. The only
 * database read is the inviting owner's own GitHub OAuth token, used to lift
 * the unauthenticated rate limit (see `lookupGithubUser`).
 */

import { query } from "@/lib/services/db";

/**
 * GitHub's own login grammar: 1-39 characters of letters, digits and single
 * hyphens, starting and ending with an alphanumeric (no `--`).
 */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/**
 * What an owner typed, as a bare login — `@Alice ` becomes `Alice` — or null
 * when it cannot be a GitHub login. Case is kept: GitHub logins are
 * case-insensitive, and the lookup returns the canonical casing.
 */
export function normalizeGithubLogin(raw: string): string | null {
  let login = raw.trim();
  if (login.startsWith("@")) login = login.slice(1);
  return LOGIN.test(login) ? login : null;
}

export type GithubUserLookup =
  | { ok: true; id: string; login: string }
  | { ok: false; reason: "not_found" | "unavailable" };

/**
 * The inviting owner's own GitHub OAuth access token, stored by their GitHub
 * sign-in, or null when they have none. A secret: never logged, never returned
 * to a client — it only ever rides in the Authorization header below.
 */
async function ownerGithubToken(userId: number): Promise<string | null> {
  const { rows } = await query<{ access_token: string }>(
    `select access_token from accounts
      where "userId" = $1 and provider = 'github' and access_token is not null
      limit 1`,
    [userId],
  );
  return rows[0]?.access_token ?? null;
}

export type GithubLookupOptions = {
  /** The inviting owner's user id: their GitHub sign-in token authenticates the lookup. */
  ownerUserId?: number | null;
  fetchImpl?: typeof fetch;
};

/**
 * Resolve a (normalized) login through GitHub's users endpoint. A 404 — or an
 * account that is not a person (`type !== "User"`, e.g. an organization, which
 * cannot sign in to read a share) — is "no such user"; anything else that is
 * not a success — a rate limit, a 5xx, a network failure, an unreadable body —
 * is "unavailable", so the owner is told to retry rather than that the person
 * does not exist. Each request gives up after five seconds, which lands as
 * "unavailable" too.
 *
 * Authentication, to lift GitHub's 60-an-hour unauthenticated limit: the
 * inviting owner's own GitHub OAuth token first, then the optional
 * `GITHUB_TOKEN`, then none. An authenticated call that answers 401 (a revoked
 * or expired token) is retried once unauthenticated.
 */
export async function lookupGithubUser(
  login: string,
  { ownerUserId = null, fetchImpl = fetch }: GithubLookupOptions = {},
): Promise<GithubUserLookup> {
  const base: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "arkaik",
  };

  try {
    const token = (ownerUserId != null ? await ownerGithubToken(ownerUserId) : null) ?? (process.env.GITHUB_TOKEN || null);
    const request = (headers: Record<string, string>) =>
      fetchImpl(`https://api.github.com/users/${encodeURIComponent(login)}`, {
        method: "GET",
        headers,
        // A hung GitHub must not hang the invite: the abort throws, and a throw is "unavailable".
        signal: AbortSignal.timeout(5000),
      });

    let res = await request(token ? { ...base, Authorization: `Bearer ${token}` } : { ...base });
    if (res.status === 401 && token) res = await request({ ...base });
    if (res.status === 404) return { ok: false, reason: "not_found" };
    if (!res.ok) return { ok: false, reason: "unavailable" };
    const json = (await res.json()) as { id?: unknown; login?: unknown; type?: unknown };
    if ((typeof json.id !== "number" && typeof json.id !== "string") || typeof json.login !== "string") {
      return { ok: false, reason: "unavailable" };
    }
    if (json.type !== "User") return { ok: false, reason: "not_found" };
    return { ok: true, id: String(json.id), login: json.login };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
