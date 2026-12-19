#!/usr/bin/env node

/**
 * The hosted assets module (docs/superpowers/specs/2026-12-19-hosted-screenshot-storage-design.md):
 * content sniffing, content-addressed ids and keys, env config, and the signed
 * bucket client — against a fake fetch, never the real bucket.
 */

const crypto = require("crypto");
const { loadAssets } = require("./load-assets");
const { MAX_ASSET_BYTES, sniffImage, assetIdFor, parseAssetId, assetKey, readAssetConfig, createAssetBucket } = loadAssets();

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`PASS: ${name}`);
  else { failures++; console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`); }
}

const bytes = (...xs) => Uint8Array.from(xs);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10);
const WEBP = Uint8Array.from([...Buffer.from("RIFF"), 0x24, 0, 0, 0, ...Buffer.from("WEBPVP8 ")]);
const GIF = Uint8Array.from([...Buffer.from("GIF89a"), 1, 0, 1, 0]);

async function main() {
  check("the cap is 4 MB", MAX_ASSET_BYTES === 4 * 1024 * 1024);

  // --- sniffImage --------------------------------------------------------------
  check("sniff png", sniffImage(PNG)?.ext === "png" && sniffImage(PNG)?.contentType === "image/png");
  check("sniff jpeg", sniffImage(JPEG)?.ext === "jpg" && sniffImage(JPEG)?.contentType === "image/jpeg");
  check("sniff webp", sniffImage(WEBP)?.ext === "webp" && sniffImage(WEBP)?.contentType === "image/webp");
  check("sniff gif", sniffImage(GIF)?.ext === "gif" && sniffImage(GIF)?.contentType === "image/gif");
  check(
    "sniff refuses svg and html",
    sniffImage(Uint8Array.from(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))) === null &&
      sniffImage(Uint8Array.from(Buffer.from("<!doctype html><html></html>"))) === null,
  );
  check("sniff refuses a RIFF that is not WEBP", sniffImage(Uint8Array.from([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WAVE")])) === null);
  check("sniff refuses empty and truncated input", sniffImage(new Uint8Array(0)) === null && sniffImage(bytes(0x89, 0x50)) === null);

  // --- ids and keys ------------------------------------------------------------
  const id = assetIdFor(PNG, "png");
  const hash = crypto.createHash("sha256").update(PNG).digest("hex");
  check("assetId is the sha256 hex plus the ext", id === `${hash}.png`, id);
  check("assetId is stable", assetIdFor(PNG, "png") === id);
  check("parseAssetId reads a good id", parseAssetId(id)?.hash === hash && parseAssetId(id)?.contentType === "image/png");
  check(
    "parseAssetId refuses traversal, uppercase, short hashes and foreign exts",
    parseAssetId("../x.png") === null &&
      parseAssetId(`${hash.toUpperCase()}.png`) === null &&
      parseAssetId(`${hash.slice(1)}.png`) === null &&
      parseAssetId(`${hash}.svg`) === null &&
      parseAssetId(`${hash}.png/../../a`) === null,
  );
  check("assetKey namespaces by project", assetKey("p1", id) === `projects/p1/${id}`);

  // --- config ------------------------------------------------------------------
  const env = {
    S3_ENDPOINT: "https://s3.example.test/",
    S3_REGION: "eu-west-par",
    S3_ACCESS_KEY: "AK",
    S3_SECRET_KEY: "SK",
    BUCKET_NAME: "bkt",
  };
  for (const key of Object.keys(env)) {
    const partial = { ...env };
    delete partial[key];
    check(`config is null without ${key}`, readAssetConfig(partial) === null);
  }
  check("config falls back to path-style", readAssetConfig(env)?.objectBase === "https://s3.example.test/bkt");
  check(
    "config uses URL_PREFIX when set",
    readAssetConfig({ ...env, URL_PREFIX: "https://bkt.s3.example.test/" })?.objectBase === "https://bkt.s3.example.test",
  );

  // --- bucket client -----------------------------------------------------------
  const calls = [];
  let status = 200;
  const fakeFetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    calls.push({ url: req.url, method: req.method, headers: req.headers, body: req.method === "PUT" ? new Uint8Array(await req.arrayBuffer()) : null });
    return new Response(status === 200 ? PNG : "<Error/>", { status });
  };
  const bucket = createAssetBucket(readAssetConfig({ ...env, URL_PREFIX: "https://bkt.s3.example.test" }), fakeFetch);

  await bucket.put(`projects/p/${id}`, PNG, "image/png");
  const put = calls[0];
  check("put targets the object url", put?.url === `https://bkt.s3.example.test/projects/p/${id}`, put?.url);
  check("put is a PUT", put?.method === "PUT");
  check("put is signed", (put?.headers.get("authorization") ?? "").startsWith("AWS4-HMAC-SHA256"), put?.headers.get("authorization"));
  check("put sends the content type", put?.headers.get("content-type") === "image/png");
  check("put sends the bytes", put?.body?.length === PNG.length);
  check("put never asks for a public acl", !put?.headers.has("x-amz-acl"));

  const got = await bucket.get(`projects/p/${id}`);
  check("get returns the response", got !== null && calls[1]?.method === "GET" && (calls[1]?.headers.get("authorization") ?? "").startsWith("AWS4-HMAC-SHA256"));

  status = 404;
  check("get maps 404 to null", (await bucket.get("projects/p/missing.png")) === null);
  status = 500;
  let threw = false;
  try { await bucket.get("projects/p/x.png"); } catch { threw = true; }
  check("get throws on a 500", threw);
  threw = false;
  try { await bucket.put("projects/p/x.png", PNG, "image/png"); } catch { threw = true; }
  check("put throws on a 500", threw);

  console.log(failures === 0 ? "\nAll assets tests passed." : `\n${failures} assets test(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
