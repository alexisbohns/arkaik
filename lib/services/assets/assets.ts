import { createHash } from "node:crypto";

import {
  MAX_SCREENSHOT_UPLOAD_BYTES,
  screenshotImageContentType,
  sniffScreenshotImage,
  type ScreenshotImageExt,
} from "@arkaik/schema";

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
export const MAX_ASSET_BYTES = MAX_SCREENSHOT_UPLOAD_BYTES;

export type AssetExt = ScreenshotImageExt;

const ASSET_ID = /^([0-9a-f]{64})\.(png|jpg|webp|gif)$/;

/** The image type the bytes themselves declare, or null for anything else (shared with the MCP server and CLI). */
export const sniffImage = sniffScreenshotImage;

/** `<sha256 hex>.<ext>`. */
export function assetIdFor(bytes: Uint8Array, ext: AssetExt): string {
  return `${createHash("sha256").update(bytes).digest("hex")}.${ext}`;
}

/** A well-formed asset id, or null. The only gate between a URL segment and a bucket key. */
export function parseAssetId(id: string): { hash: string; ext: AssetExt; contentType: string } | null {
  const match = ASSET_ID.exec(id);
  if (!match) return null;
  const ext = match[2] as AssetExt;
  return { hash: match[1], ext, contentType: screenshotImageContentType(ext) };
}

/** The bucket key for one project's asset. */
export function assetKey(projectId: string, assetId: string): string {
  return `projects/${projectId}/${assetId}`;
}

/** The URL the screenshot slot stores: the authenticated read route on this deployment. */
export function assetUrl(origin: string, projectId: string, assetId: string): string {
  return `${origin}/api/graph/projects/${encodeURIComponent(projectId)}/assets/${assetId}`;
}
