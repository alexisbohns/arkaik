import { RemoteProviderError } from "@/lib/data/remote-provider";

/**
 * The owner's side of sharing a hosted project read-only: the three calls the
 * Share panel makes against `/api/graph/projects/:id/shares`
 * (app/api/graph/projects/[projectId]/shares/route.ts).
 *
 * A refusal throws a `RemoteProviderError` carrying the HTTP status and the
 * server's body, so the panel can pick its copy from `body.error` (see
 * `shareErrorCode`) instead of showing whatever string came back.
 */

export interface ProjectShare {
  /** GitHub's numeric account id, as text — the key a revoke names. */
  providerAccountId: string;
  login: string;
  createdAt: string;
}

const base = (projectId: string) => `/api/graph/projects/${encodeURIComponent(projectId)}/shares`;

async function parse(res: Response): Promise<unknown> {
  // A 204 has no body, and an error page may not be JSON: neither is a reason
  // to lose the status the caller needs.
  return res.json().catch(() => null);
}

async function refuse(res: Response): Promise<never> {
  const body = await parse(res);
  const message = (body as { message?: string; error?: string } | null)?.message ?? `Request failed (${res.status}).`;
  throw new RemoteProviderError(res.status, body, message);
}

export async function listShares(projectId: string): Promise<ProjectShare[]> {
  const res = await fetch(base(projectId), { cache: "no-store" });
  if (!res.ok) return refuse(res);
  return ((await res.json()) as { shares: ProjectShare[] }).shares;
}

/** Idempotent on the server: sharing with someone who already has access answers 200 with the same share. */
export async function addShare(projectId: string, login: string): Promise<ProjectShare> {
  const res = await fetch(base(projectId), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ login }),
  });
  if (!res.ok) return refuse(res);
  return ((await res.json()) as { share: ProjectShare }).share;
}

export async function removeShare(projectId: string, providerAccountId: string): Promise<void> {
  const res = await fetch(`${base(projectId)}?account=${encodeURIComponent(providerAccountId)}`, {
    method: "DELETE",
  });
  // Already gone is the state the caller wanted.
  if (!res.ok && res.status !== 404) return refuse(res);
}

/** The `error` code of a refused share call, when the server named one. */
export function shareErrorCode(err: unknown): string | null {
  if (!(err instanceof RemoteProviderError)) return null;
  const code = (err.body as { error?: unknown } | null)?.error;
  return typeof code === "string" ? code : null;
}
