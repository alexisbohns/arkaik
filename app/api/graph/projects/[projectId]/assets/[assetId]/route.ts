import { getCaller, hasScope } from "@/lib/services/auth";
import { servicesConfigured, servicesUnavailable } from "@/lib/services/db";
import { readAccessOf } from "@/lib/services/graph/access";
import { projectAccess } from "@/lib/services/graph/store";
import { assetKey, parseAssetId } from "@/lib/services/assets/assets";
import { getAssetBucket } from "@/lib/services/assets/bucket";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `GET` — a project's screenshot, streamed from the private bucket to a caller
 * who may read the project: an owner, someone it is shared with, or a token
 * with `graph:read` (spec 2026-12-19). This route IS the asset's URL; there is
 * no presigned link and no public object, so the URL is worthless outside an
 * Arkaik session or token. `<img>` tags on the app's own origin send the
 * session cookie, which is why maps and panels need no change.
 *
 * A stranger, a malformed id and a missing object are the same 404. The
 * content type is derived from the id (whose extension the upload decided from
 * the bytes), never from what the bucket says, and the response forbids
 * sniffing and every subresource — an image is all it can ever be.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ projectId: string; assetId: string }> },
): Promise<Response> {
  if (!servicesConfigured()) return servicesUnavailable("Graph");
  const bucket = getAssetBucket();
  if (!bucket) {
    return Response.json(
      { error: "assets_unavailable", message: "Screenshot storage is not configured on this deployment." },
      { status: 503 },
    );
  }

  const caller = await getCaller(req);
  if (!caller) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!hasScope(caller, "graph:read")) {
    return Response.json({ error: "insufficient_scope", required: "graph:read" }, { status: 403 });
  }

  const { projectId, assetId } = await params;
  const asset = parseAssetId(assetId);
  if (!asset) return notFound();
  if ((await projectAccess(projectId, readAccessOf(caller))) === null) return notFound();

  const etag = `"${asset.hash}"`;
  const headers = {
    "cache-control": "private, max-age=31536000, immutable",
    etag,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'",
  };
  // Content-addressed: a matching tag is the same bytes, so the bucket need not be asked.
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });

  let object: Response | null;
  try {
    object = await bucket.get(assetKey(projectId, assetId));
  } catch (err) {
    console.error("[assets] read failed:", err instanceof Error ? err.message : "unknown error");
    return Response.json({ error: "storage_failed" }, { status: 502 });
  }
  if (!object) return notFound();

  const length = object.headers.get("content-length");
  return new Response(object.body, {
    status: 200,
    headers: { ...headers, "content-type": asset.contentType, ...(length ? { "content-length": length } : {}) },
  });
}

function notFound(): Response {
  return Response.json({ error: "not_found" }, { status: 404 });
}
