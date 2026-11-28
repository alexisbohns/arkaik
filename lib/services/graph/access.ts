import type { Caller } from "@/lib/services/auth";

/**
 * What a READ of a hosted project is scoped by: the owners the requester
 * belongs to, and the GitHub account a share may have been addressed to
 * (db/migrations/014_project_shares.sql).
 *
 * Reads take this instead of a bare `ownerIds` on purpose. A second positional
 * argument is one a call site can forget; a changed parameter TYPE makes `tsc`
 * name every call site that still passes the old thing. Writes do NOT take it:
 * they keep `ownerIds`, so a share can never carry a write.
 */
export interface ReadAccess {
  ownerIds: readonly string[];
  /** Null never matches a share — today's owner-only behaviour exactly. */
  githubAccountId: string | null;
}

/**
 * The access a request's caller reads with. A token caller's
 * `githubAccountId` is always null (lib/services/auth.ts), so a share never
 * applies to a bearer token — no special case needed here.
 */
export function readAccessOf(caller: Pick<Caller, "ownerIds" | "githubAccountId">): ReadAccess {
  return { ownerIds: caller.ownerIds, githubAccountId: caller.githubAccountId };
}

/**
 * Owner-only read access, for INTERNAL callers that act as the owner — the
 * GitHub webhook, the PR planner — and have no requester whose shares could
 * apply.
 */
export function ownerOnly(ownerIds: readonly string[]): ReadAccess {
  return { ownerIds, githubAccountId: null };
}
