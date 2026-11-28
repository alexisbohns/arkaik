import type { Caller } from "@/lib/services/auth";
import { readAccessOf } from "@/lib/services/graph/access";
import { projectAccess } from "@/lib/services/graph/store";

/**
 * The write routes' read-only gate for project sharing
 * (db/migrations/014_project_shares.sql).
 *
 * A shared project is readable but never writable. Every write handler calls
 * this right after its scope check and BEFORE any read or body parse: several
 * of those handlers pre-read the project with owner-only access, which would
 * answer a reader with a 404 — indistinguishable from a stranger — instead of
 * the 403 that tells them the project is theirs to look at but not to change.
 *
 * Returns the 403 to send back when the caller is a reader of `projectId`,
 * and null otherwise. An owner, a stranger and a missing project all fall
 * through to the handler, which answers them exactly as it did before sharing
 * existed (a stranger gets its usual 404, never this 403).
 */
export async function refuseReaderWrite(caller: Caller, projectId: string): Promise<Response | null> {
  // Token callers, and sessions with no GitHub account, can never hold a share:
  // skip the query, nothing could make them a reader.
  if (caller.githubAccountId === null) return null;
  const access = await projectAccess(projectId, readAccessOf(caller));
  if (access !== "viewer") return null;
  return Response.json(
    { error: "read_only", message: "This project is shared with you read-only." },
    { status: 403 },
  );
}
