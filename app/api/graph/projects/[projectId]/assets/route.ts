import { getCaller, hasScope } from "@/lib/services/auth";
import { servicesConfigured, servicesUnavailable } from "@/lib/services/db";
import { readAccessOf } from "@/lib/services/graph/access";
import { projectAccess } from "@/lib/services/graph/store";
import { refuseReaderWrite } from "@/lib/services/graph/write-guard";
import { MAX_ASSET_BYTES, assetIdFor, assetKey, assetUrl, sniffImage } from "@/lib/services/assets/assets";
import { getAssetBucket } from "@/lib/services/assets/bucket";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST` — upload a screenshot into the project's private bucket
 * (docs/superpowers/specs/2026-12-19-hosted-screenshot-storage-design.md).
 *
 * The body is the raw image. Its type is what its magic bytes say (PNG, JPEG,
 * WebP or GIF), never the declared `content-type`. The object is stored
 * private, content-addressed under `projects/{projectId}/`, and the answer is
 * `{ id, url, bytes, content_type }` where `url` is this deployment's
 * authenticated read route — the value to hand `record_screenshot` or the
 * screenshot door. Nothing here ever produces a URL that works without an
 * Arkaik session or token.
 *
 * Scope: `graph:write`, or the CI scope `screenshot:append` (a leaked CI
 * token can post a picture, as before). Owners only: a reader of a shared
 * project gets 403 `read_only`, anyone else 404.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  if (!servicesConfigured()) return servicesUnavailable("Graph");
  const bucket = getAssetBucket();
  if (!bucket) return assetsUnavailable();

  const caller = await getCaller(req);
  if (!caller) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!hasScope(caller, "graph:write") && !hasScope(caller, "screenshot:append")) {
    return Response.json({ error: "insufficient_scope", required: "screenshot:append" }, { status: 403 });
  }

  const { projectId } = await params;
  const readOnly = await refuseReaderWrite(caller, projectId);
  if (readOnly) return readOnly;
  if ((await projectAccess(projectId, readAccessOf(caller))) !== "owner") {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_ASSET_BYTES) return tooLarge();
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > MAX_ASSET_BYTES) return tooLarge();

  const image = sniffImage(bytes);
  if (!image) {
    return Response.json(
      { error: "unsupported_media_type", message: "The body must be a PNG, JPEG, WebP or GIF image." },
      { status: 415 },
    );
  }

  const id = assetIdFor(bytes, image.ext);
  try {
    await bucket.put(assetKey(projectId, id), bytes, image.contentType);
  } catch (err) {
    console.error("[assets] upload failed:", err instanceof Error ? err.message : "unknown error");
    return Response.json({ error: "storage_failed", message: "The image could not be stored." }, { status: 502 });
  }

  return Response.json(
    { id, url: assetUrl(new URL(req.url).origin, projectId, id), bytes: bytes.length, content_type: image.contentType },
    { status: 201 },
  );
}

function tooLarge(): Response {
  return Response.json({ error: "payload_too_large", limit: MAX_ASSET_BYTES }, { status: 413 });
}

function assetsUnavailable(): Response {
  return Response.json(
    { error: "assets_unavailable", message: "Screenshot storage is not configured on this deployment." },
    { status: 503 },
  );
}
