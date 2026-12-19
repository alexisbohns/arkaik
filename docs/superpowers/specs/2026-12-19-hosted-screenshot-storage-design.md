# Hosted screenshot storage: a private bucket behind an authenticated door

**Date:** 2026-12-19 · **Status:** approved 2026-12-19

## Intent

An agent that updates a hosted map should be able to upload a screen first,
get back the asset's URL, and record it on a view or acceptance with the
screenshot door that already exists (`record_screenshot`, `arkaik shot`,
`POST …/screenshots`). The bytes live in the operator's OVH S3 bucket.

The one rule that shapes everything: **the bucket is private and no link is
ever public.** OVH cannot make a bucket public, only single objects, and we
never do that. A screenshot is readable only by someone Arkaik already lets
read the project (its owners, and people it is shared with read-only).

## Goals / non-goals / anti-goals

- Goal: upload an image to a hosted project and get a stable `https://` URL
  that the existing `url` screenshot form accepts unchanged.
- Goal: every read is authorized by Arkaik, every time.
- Goal: agents (MCP, CLI) can upload-and-record in one step.
- Non-goal: the panel's drop zone moving off data URIs (a later change).
- Non-goal: Publik (`/p/…`) snapshots showing these shots. Their anonymous
  readers get the placeholder the preview already renders for an asset it
  cannot resolve. Decided 2026-12-19: if public links ever need screens, they
  get a **copy** owned by the snapshot, never the original object made public.
- Anti-goal: a presigned GET link, a public-read ACL, or anything else that
  works for whoever holds the URL. That is a public link with a timer.

## Approaches considered

1. **Stream through Arkaik (picked).** `GET` checks access, fetches the
   object from S3 with the server's credentials and streams it back.
   Strict: the URL is useless without an Arkaik session or token. Costs
   function egress and caps an image at Vercel's 4.5 MB response limit.
2. **302 to a short-lived presigned GET.** Cheaper (bytes go bucket → browser,
   no size cap), but the presigned URL is a bearer link for its lifetime.
   Rejected by the rule above.
3. **Public object per file.** Rejected outright; also cannot be revoked by
   deleting a Publik snapshot or a share.

## Design

- **Config** (server-only): `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`,
  `S3_SECRET_KEY`, `BUCKET_NAME`, and `URL_PREFIX` (the bucket's own
  virtual-hosted base, used as the request base for objects; falls back to
  path-style `${S3_ENDPOINT}/${BUCKET_NAME}`). Without them every asset route
  answers 503 `assets_unavailable` and nothing else changes.
- **Keys** are content-addressed: `projects/{projectId}/{sha256}.{ext}`. The
  same image uploaded twice is the same object and the same URL, so the
  door's `unchanged` skip works for free. Objects are never deleted (history
  references them).
- **Upload** `POST /api/graph/projects/{id}/assets`, raw image bytes as the
  body. Scope `graph:write` or `screenshot:append` (the CI scope can post a
  picture, as before); a read-only collaborator gets the usual 403
  `read_only`; only an owner may write, anyone else gets 404. PNG, JPEG, WebP
  or GIF, decided by **magic bytes**, never the declared type (no SVG: it can
  carry script). At most 4 MB. Answers 201
  `{ id, url, bytes, content_type }` with
  `url = {request origin}/api/graph/projects/{id}/assets/{id}`.
- **Read** `GET /api/graph/projects/{id}/assets/{assetId}`. Session or token
  with `graph:read`; `projectAccess` must say owner or viewer, otherwise 404
  (a stranger and a missing asset look the same). The content type comes
  from the id's extension, never from the bucket. Headers:
  `Cache-Control: private, max-age=31536000, immutable`, `ETag` = the hash,
  `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`.
  `<img>` tags on the app's own origin send the session cookie, so maps,
  cards and the preview dialog need no change.
- **S3 client:** `aws4fetch` (SigV4 over `fetch`, no SDK weight), behind a
  tiny `putObject` / `getObject` seam the tests replace.
- **Agents:** MCP `record_screenshot` and `arkaik shot` gain a `file` option
  that uploads, then records the returned URL (`source: manual`, `form: url`).

## Known limits (accepted)

- An image above 4 MB is refused (413).
- Local dev answers `http://localhost…` URLs, which the `url` form (https
  only) refuses; uploads are meant for the deployed app.
- Exported bundles keep these URLs; they render only for someone signed in
  to the deployment with access to the project.
- No per-project storage quota yet.

## Shipping

Two parts, stacked: (1) the store and both routes, with docs and env example;
(2) the MCP and CLI `file` option.
