/**
 * GitHub username lookup for project sharing: turns what an owner typed into the
 * account a share is keyed on.
 *
 * A share addresses GitHub's numeric account id, never the login, so a rename on
 * GitHub cannot move or break it — the login is resolved here once, at invite
 * time, and the id is what gets stored.
 *
 * No `server-only`, no database: one injectable `fetch`, so a test never reaches
 * the real API.
 */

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
 * Resolve a (normalized) login through GitHub's public users endpoint. A 404 is
 * "no such user"; anything else that is not a success — a rate limit, a 5xx, a
 * network failure, an unreadable body — is "unavailable", so the owner is told
 * to retry rather than that the person does not exist. The request gives up
 * after five seconds, which lands as "unavailable" too.
 */
export async function lookupGithubUser(
  login: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GithubUserLookup> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "arkaik",
  };
  // Optional: lifts the unauthenticated rate limit. Never required.
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

  try {
    const res = await fetchImpl(`https://api.github.com/users/${encodeURIComponent(login)}`, {
      method: "GET",
      headers,
      // A hung GitHub must not hang the invite: the abort throws, and a throw is "unavailable".
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 404) return { ok: false, reason: "not_found" };
    if (!res.ok) return { ok: false, reason: "unavailable" };
    const json = (await res.json()) as { id?: unknown; login?: unknown };
    if ((typeof json.id !== "number" && typeof json.id !== "string") || typeof json.login !== "string") {
      return { ok: false, reason: "unavailable" };
    }
    return { ok: true, id: String(json.id), login: json.login };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
