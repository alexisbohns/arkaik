import "server-only";

import { AwsClient } from "aws4fetch";

/**
 * The private S3 bucket behind hosted screenshots (OVH Object Storage in
 * production). Two calls, both signed with the server's credentials:
 * `put` and `get`. There is deliberately no presign, no ACL, no public URL —
 * every read goes through `GET /api/graph/projects/{id}/assets/{assetId}`,
 * which checks the caller's access first (spec 2026-12-19).
 */

export interface AssetConfig {
  /** Where objects live: `${objectBase}/${key}`. */
  objectBase: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface AssetBucket {
  put(key: string, bytes: Uint8Array<ArrayBuffer>, contentType: string): Promise<void>;
  /** The bucket's response for the object, or null when it does not exist. Throws on any other failure. */
  get(key: string): Promise<Response | null>;
}

const trimSlashes = (s: string): string => s.replace(/\/+$/, "");

function blankToUndefined(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}

/**
 * Read the bucket settings, or null when any required one is missing — the
 * asset routes then answer 503 and nothing else in the app changes.
 * `URL_PREFIX` is the bucket's own (virtual-hosted) base; without it, objects
 * are addressed path-style under `S3_ENDPOINT`.
 */
export function readAssetConfig(env: Record<string, string | undefined> = process.env): AssetConfig | null {
  const endpoint = blankToUndefined(env.S3_ENDPOINT);
  const region = blankToUndefined(env.S3_REGION);
  const accessKeyId = blankToUndefined(env.S3_ACCESS_KEY);
  const secretAccessKey = blankToUndefined(env.S3_SECRET_KEY);
  const bucket = blankToUndefined(env.BUCKET_NAME);
  if (!endpoint || !region || !accessKeyId || !secretAccessKey || !bucket) return null;
  const prefix = blankToUndefined(env.URL_PREFIX);
  const objectBase = prefix ? trimSlashes(prefix) : `${trimSlashes(endpoint)}/${bucket}`;
  return { objectBase, region, accessKeyId, secretAccessKey };
}

export function createAssetBucket(config: AssetConfig, fetchImpl?: typeof fetch): AssetBucket {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    region: config.region,
    service: "s3",
  });
  const doFetch = fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const urlOf = (key: string): string => `${config.objectBase}/${key}`;

  return {
    async put(key, bytes, contentType) {
      const signed = await client.sign(urlOf(key), {
        method: "PUT",
        body: bytes,
        headers: { "content-type": contentType, "content-length": String(bytes.length) },
      });
      const res = await doFetch(signed);
      if (!res.ok) throw new Error(`bucket PUT failed with ${res.status}`);
      await res.body?.cancel();
    },
    async get(key) {
      const signed = await client.sign(urlOf(key), { method: "GET" });
      const res = await doFetch(signed);
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`bucket GET failed with ${res.status}`);
      }
      return res;
    },
  };
}

let memo: { bucket: AssetBucket | null } | undefined;

/** The deployment's bucket, built once from the environment; null when unconfigured. */
export function getAssetBucket(): AssetBucket | null {
  if (memo === undefined) {
    const config = readAssetConfig();
    memo = { bucket: config ? createAssetBucket(config) : null };
  }
  return memo.bucket;
}
