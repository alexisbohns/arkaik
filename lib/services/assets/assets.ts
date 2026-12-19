import { createHash } from "node:crypto";

/**
 * The pure core of hosted screenshot storage
 * (docs/superpowers/specs/2026-12-19-hosted-screenshot-storage-design.md).
 *
 * Content-addressed: an asset's id is the sha256 of its bytes plus the
 * extension its MAGIC BYTES say, never the type the uploader declared. The same
 * image uploaded twice is one object and one URL, so the screenshot door's
 * `unchanged` skip holds for free. SVG is deliberately absent: it can carry
 * script, and these bytes are served from the app's own origin.
 */

/** Under Vercel's 4.5 MB request/response body limit, with room for headers. */
export const MAX_ASSET_BYTES = 4 * 1024 * 1024;

export type AssetExt = "png" | "jpg" | "webp" | "gif";

const CONTENT_TYPES: Record<AssetExt, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

const ASSET_ID = /^([0-9a-f]{64})\.(png|jpg|webp|gif)$/;

function startsWith(bytes: Uint8Array, prefix: readonly number[], at = 0): boolean {
  if (bytes.length < at + prefix.length) return false;
  return prefix.every((b, i) => bytes[at + i] === b);
}

const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/** The image type the bytes themselves declare, or null for anything else. */
export function sniffImage(bytes: Uint8Array): { ext: AssetExt; contentType: string } | null {
  let ext: AssetExt | null = null;
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ext = "png";
  else if (startsWith(bytes, [0xff, 0xd8, 0xff])) ext = "jpg";
  else if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) ext = "webp";
  else if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) ext = "gif";
  return ext === null ? null : { ext, contentType: CONTENT_TYPES[ext] };
}

/** `<sha256 hex>.<ext>`. */
export function assetIdFor(bytes: Uint8Array, ext: AssetExt): string {
  return `${createHash("sha256").update(bytes).digest("hex")}.${ext}`;
}

/** A well-formed asset id, or null. The only gate between a URL segment and a bucket key. */
export function parseAssetId(id: string): { hash: string; ext: AssetExt; contentType: string } | null {
  const match = ASSET_ID.exec(id);
  if (!match) return null;
  const ext = match[2] as AssetExt;
  return { hash: match[1], ext, contentType: CONTENT_TYPES[ext] };
}

/** The bucket key for one project's asset. */
export function assetKey(projectId: string, assetId: string): string {
  return `projects/${projectId}/${assetId}`;
}

/** The URL the screenshot slot stores: the authenticated read route on this deployment. */
export function assetUrl(origin: string, projectId: string, assetId: string): string {
  return `${origin}/api/graph/projects/${encodeURIComponent(projectId)}/assets/${assetId}`;
}
