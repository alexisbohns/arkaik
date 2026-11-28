import { getCaller, type Caller } from "@/lib/services/auth";
import { servicesConfigured, servicesUnavailable } from "@/lib/services/db";
import { readAccessOf } from "@/lib/services/graph/access";
import { addShare, listShares, removeShare } from "@/lib/services/graph/shares";
import { projectAccess } from "@/lib/services/graph/store";
import { lookupGithubUser, normalizeGithubLogin } from "@/lib/services/github/users";

/**
 * Share management for a hosted project (db/migrations/014_project_shares.sql):
 * who it is shared with, read-only, by GitHub account.
 *
 * OWNER-ONLY AND SESSION-ONLY. A bearer token is refused outright
 * (`session_required`) — an agent credential must not be able to widen who can
 * read a project. Past that, the answer follows `projectAccess`: a stranger or a
 * missing project is a 404, a reader is a 403 `read_only` (they can see the
 * project but not who else can), and only the owner proceeds.
 *
 * This route does NOT call `refuseReaderWrite`: that guard answers a reader on
 * the routes whose own check would 404 them, whereas this route resolves the
 * role itself (the source gate in tests/services/graph-shares.test.js allowlists
 * POST and DELETE here for that reason, and the tests pin the reader's 403).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ projectId: string }> };

/** The caller who may manage shares of `projectId`, or the Response that refuses them. */
async function ownerOf(req: Request, projectId: string): Promise<{ caller: Caller } | { refusal: Response }> {
  const caller = await getCaller(req);
  if (!caller) return { refusal: Response.json({ error: "unauthorized" }, { status: 401 }) };
  if (caller.via !== "session") {
    return { refusal: Response.json({ error: "session_required" }, { status: 403 }) };
  }
  const access = await projectAccess(projectId, readAccessOf(caller));
  if (access === null) return { refusal: Response.json({ error: "not_found" }, { status: 404 }) };
  if (access === "viewer") {
    return {
      refusal: Response.json(
        { error: "read_only", message: "This project is shared with you read-only." },
        { status: 403 },
      ),
    };
  }
  return { caller };
}

export async function GET(req: Request, { params }: Params): Promise<Response> {
  if (!servicesConfigured()) return servicesUnavailable("Graph");
  const { projectId } = await params;
  try {
    const who = await ownerOf(req, projectId);
    if ("refusal" in who) return who.refusal;
    return Response.json({ shares: await listShares(projectId) }, { status: 200 });
  } catch (err) {
    console.error("[graph] GET shares failed:", err instanceof Error ? err.message : "unknown error");
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}

/** POST { login } — share with a GitHub user. Idempotent: 201 when new, 200 when already shared. */
export async function POST(req: Request, { params }: Params): Promise<Response> {
  if (!servicesConfigured()) return servicesUnavailable("Graph");
  const { projectId } = await params;
  try {
    const who = await ownerOf(req, projectId);
    if ("refusal" in who) return who.refusal;
    const { caller } = who;

    let body: { login?: unknown };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return Response.json({ error: "invalid_json" }, { status: 400 });
    }
    const login = typeof body?.login === "string" ? normalizeGithubLogin(body.login) : null;
    if (login === null) {
      return Response.json(
        { error: "invalid_login", message: "Enter a GitHub username, like @octocat." },
        { status: 400 },
      );
    }

    const found = await lookupGithubUser(login, { ownerUserId: caller.userId });
    if (!found.ok) {
      if (found.reason === "not_found") {
        return Response.json(
          { error: "unknown_github_user", message: `No GitHub user named ${login}.` },
          { status: 404 },
        );
      }
      return Response.json(
        { error: "github_unavailable", message: "GitHub could not be reached. Try again in a moment." },
        { status: 502 },
      );
    }

    if (found.id === caller.githubAccountId) {
      return Response.json(
        { error: "cannot_share_with_self", message: "This project is already yours." },
        { status: 400 },
      );
    }

    const result = await addShare({
      projectId,
      providerAccountId: found.id,
      login: found.login,
      invitedBy: caller.userId,
    });
    if (!result.ok) {
      return Response.json(
        { error: "share_limit", message: "A project can be shared with at most 25 people." },
        { status: 409 },
      );
    }
    return Response.json({ share: result.share }, { status: result.created ? 201 : 200 });
  } catch (err) {
    console.error("[graph] POST shares failed:", err instanceof Error ? err.message : "unknown error");
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}

/** DELETE ?account=<providerAccountId> — revoke a share. Effective on the reader's next request. */
export async function DELETE(req: Request, { params }: Params): Promise<Response> {
  if (!servicesConfigured()) return servicesUnavailable("Graph");
  const { projectId } = await params;
  try {
    const who = await ownerOf(req, projectId);
    if ("refusal" in who) return who.refusal;

    const account = new URL(req.url).searchParams.get("account");
    if (!account) {
      return Response.json(
        { error: "invalid_account", message: "`?account=<GitHub account id>` is required." },
        { status: 400 },
      );
    }
    const removed = await removeShare(projectId, account);
    if (!removed) return Response.json({ error: "not_found" }, { status: 404 });
    return new Response(null, { status: 204 });
  } catch (err) {
    console.error("[graph] DELETE shares failed:", err instanceof Error ? err.message : "unknown error");
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}
