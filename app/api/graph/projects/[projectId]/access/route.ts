import { getCaller, hasScope } from "@/lib/services/auth";
import { servicesConfigured, servicesUnavailable } from "@/lib/services/db";
import { readAccessOf } from "@/lib/services/graph/access";
import { projectAccess, projectSharedBy } from "@/lib/services/graph/store";

/**
 * GET — the caller's access to one project: `{ access: "owner" }`, or
 * `{ access: "viewer", sharedBy }` for a project shared with them read-only.
 *
 * `sharedBy` follows the listing's rule exactly (`projectSharedBy` in store.ts):
 * the inviter's current name, or "another Arkaik user" — never an email.
 *
 * A stranger and a missing project are the same 404. Read-only on purpose, so
 * it needs no write guard.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  if (!servicesConfigured()) return servicesUnavailable("Graph");

  const caller = await getCaller(req);
  if (!caller) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!hasScope(caller, "graph:read")) {
    return Response.json({ error: "insufficient_scope", required: "graph:read" }, { status: 403 });
  }

  const { projectId } = await params;
  try {
    const access = await projectAccess(projectId, readAccessOf(caller));
    if (access === null) return Response.json({ error: "not_found" }, { status: 404 });
    if (access === "owner") return Response.json({ access }, { status: 200 });
    const sharedBy = (await projectSharedBy(projectId, caller.githubAccountId)) ?? "another Arkaik user";
    return Response.json({ access, sharedBy }, { status: 200 });
  } catch (err) {
    console.error("[graph] GET access failed:", err instanceof Error ? err.message : "unknown error");
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}
