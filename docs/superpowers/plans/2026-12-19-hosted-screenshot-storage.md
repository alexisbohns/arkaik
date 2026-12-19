# Hosted screenshot storage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agents upload a screenshot to a hosted project's private OVH bucket, get an Arkaik URL back, and record it; only people with access to the project can ever load it.

**Architecture:** A DB-free `lib/services/assets/` module (content sniffing, keys, config, a SigV4 bucket client over `aws4fetch`) behind two route handlers: `POST …/assets` (upload) and `GET …/assets/{assetId}` (authorized stream). The MCP store and `arkaik shot` gain an upload step that feeds the existing `record_screenshot` paths.

**Tech Stack:** Next.js 16 route handlers (Node runtime), `aws4fetch`, plain-Node transpile-on-the-fly tests (`tests/services/load-*.js` idiom).

**Spec:** `docs/superpowers/specs/2026-12-19-hosted-screenshot-storage-design.md`

## Global Constraints

- Never a presigned GET, a public ACL, or any URL usable without an Arkaik session or token.
- Env (server-only): `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `BUCKET_NAME`, `URL_PREFIX`. Any of the first five unset → 503 `{ error: "assets_unavailable" }`.
- Key: `projects/{projectId}/{sha256hex}.{ext}`; asset id: `{sha256hex}.{ext}`, ext ∈ `png | jpg | webp | gif`.
- Types decided by magic bytes only; no SVG. Max `MAX_ASSET_BYTES = 4 * 1024 * 1024`.
- Read headers: `Cache-Control: private, max-age=31536000, immutable`, `ETag: "<sha256>"`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`.
- Upload scope `graph:write` or `screenshot:append`; read scope `graph:read`. Reader on upload → `refuseReaderWrite` 403; non-owner → 404.
- Asset URL: `${new URL(req.url).origin}/api/graph/projects/${projectId}/assets/${assetId}` (the Publik precedent).

## Review Focus

- A body that claims `image/png` but is HTML/SVG → 415, never stored. (Task 1 test `sniff refuses svg and html`.)
- An `assetId` with `../`, uppercase hex, or a foreign ext in the GET path → 404 without touching the bucket. (Task 2 test `get refuses malformed ids`.)
- A viewer (shared read-only) reads → 200; a stranger → 404, same body as a missing object. (Task 2 tests.)
- Bucket answers 404 for a well-formed id → 404, not 500. (Task 2 test `get missing object`.)
- `Content-Length` above the cap → 413 before the body is read. (Task 2 test `post too large`.)

---

## Part 1 — store and routes (branch `claude/arkaik-screenshot-storage-9cfce0`)

### Task 1: the assets module

**Files:**
- Create: `lib/services/assets/assets.ts` (pure), `lib/services/assets/bucket.ts` (config + client)
- Test: `tests/services/assets.test.js`, loader `tests/services/load-assets.js`
- Modify: `package.json` (dep `aws4fetch`, script `test:assets`), `.github/workflows/ci.yml` (run it next to `test:screenshot-door`)

**Interfaces — Produces:**
- `MAX_ASSET_BYTES: number`
- `sniffImage(bytes: Uint8Array): { ext: "png"|"jpg"|"webp"|"gif"; contentType: string } | null`
- `assetIdFor(bytes: Uint8Array, ext): string` (sha256 hex + `.` + ext)
- `parseAssetId(id: string): { hash: string; ext; contentType: string } | null` — `/^[0-9a-f]{64}\.(png|jpg|webp|gif)$/`
- `assetKey(projectId: string, assetId: string): string`
- `interface AssetBucket { put(key: string, bytes: Uint8Array, contentType: string): Promise<void>; get(key: string): Promise<Response | null> }` (`null` on 404; throws on any other non-2xx)
- `readAssetConfig(env = process.env): AssetConfig | null`, `createAssetBucket(config, fetchImpl?): AssetBucket`, `getAssetBucket(): AssetBucket | null` (memoized from env). Object URL base: `URL_PREFIX` if set, else `${S3_ENDPOINT without trailing /}/${BUCKET_NAME}`. Signing: `new AwsClient({ accessKeyId, secretAccessKey, region, service: "s3" })`.

- [ ] Tests: sniff png/jpeg/webp/gif headers; `sniff refuses svg and html`; assetId is stable and lowercase; parseAssetId refuses `../x.png`, uppercase, `.svg`; config null when any of the five is missing; bucket `put` sends a signed `PUT` (has `authorization` starting `AWS4-HMAC-SHA256`) to `${URL_PREFIX}/projects/p/abc.png` with the content type, `get` maps 404 → null and 500 → throw (fake `fetchImpl`).
- [ ] Run, see fail; implement; run, see pass.
- [ ] Commit.

### Task 2: the two routes

**Files:**
- Create: `app/api/graph/projects/[projectId]/assets/route.ts` (POST), `app/api/graph/projects/[projectId]/assets/[assetId]/route.ts` (GET)
- Test: `tests/services/assets-routes.test.js` (same loader, stubbing `@/auth`, `@/lib/services/db` `servicesConfigured`, `store.projectAccess`; the bucket replaced by reassigning `bucket.getAssetBucket`)

**Interfaces — Consumes:** Task 1; `getCaller`, `hasScope`, `refuseReaderWrite`, `readAccessOf`, `projectAccess`.

POST order: services configured → bucket configured → caller (401) → scope (403 `insufficient_scope`, `required: "screenshot:append"`) → `refuseReaderWrite` → `projectAccess === "owner"` else 404 → `content-length` > cap → 413 → read `arrayBuffer`, re-check length → sniff (415 `unsupported_media_type`) → `put` → 201 `{ id, url, bytes, content_type }`. GET: configured → caller (401) → `graph:read` → `parseAssetId` (404) → `projectAccess` non-null (404) → `bucket.get` null → 404 → 200 stream `res.body` with the Global Constraints headers; `If-None-Match` equal to the ETag → 304.

- [ ] Tests: post ok → 201 + url shape + bucket got the key; post viewer → 403 `read_only`; post stranger → 404; `post too large`; post svg → 415; post no scope → 403; post unconfigured → 503. Get owner → 200 + headers + bytes; get viewer → 200; get stranger → 404; `get refuses malformed ids` (bucket never called); `get missing object` → 404; 304 on matching If-None-Match.
- [ ] Fail → implement → pass. `npx tsc --noEmit`, `npm run lint`.
- [ ] Docs: `.env.example` section "Hosted assets (screenshots)"; `docs/spec/services.md` short § "Hosted assets"; `docs/spec/bundle-format.md` § Asset Values row mention of the gated arkaik bucket.
- [ ] Commit.

## Part 2 — agents (branch stacked on part 1)

### Task 3: MCP upload

**Files:** Modify `packages/mcp/src/store.ts` (optional `uploadAsset?(bytes: Uint8Array): Promise<{ id: string; url: string }>` on `Store`), `packages/mcp/src/remote-store.ts` (POST raw bytes to `/api/graph/projects/{id}/assets`, `content-type: application/octet-stream`), `packages/mcp/src/tools.ts`. Test: `tests/mcp/remote-store.test.js`, `tests/mcp/run-mcp-tests.js` (whichever holds tool tests).

- New tool `upload_screenshot { file }` → reads the file, `ctx.store.uploadAsset` → `{ id, url }`; refuses with a ToolError in repo mode ("hosted projects only").
- `record_screenshot` accepts `file` instead of `form`/`value`: upload, then record `form: "url"` with the returned URL.
- [ ] Tests: remote store posts bytes with bearer and returns url; upload_screenshot in repo mode refuses; record_screenshot with file records the uploaded url (fake fetch).
- [ ] Fail → implement → pass (`npm run test:mcp`). Commit.

### Task 4: CLI upload

**Files:** Modify `packages/cli/src/commands/shot.ts`; test `tests/cli/shot.test.js`.

- Hosted mode: a manifest entry may carry `file` instead of `url` (path resolved against the manifest's directory), and a positional value naming an existing local file is a file. Each file is uploaded first (POST …/assets with the token), its URL replaces it, then the door call is unchanged. Kommit mode: `file` is refused with a clear message (use a relative path value instead).
- [ ] Tests: manifest with file → one upload request then door request carrying the returned url; upload 403 → exit 1 with the scope message; Kommit + file → refused.
- [ ] Fail → implement → pass (`npm run test:cli`). Update `docs/arkaik-skill` / MCP docs mention if they list tools (`docs/spec/mcp.md`). Regenerate (`npm run generate`) and check no drift. Commit.

## Final verification

- `npm run lint`, `npx tsc --noEmit`, `npm run test:assets`, `npm run test:mcp`, `npm run test:cli`, `npm run generate` + `git diff --exit-code`.
- With the owner's OK only: one real round trip against the OVH bucket from a local script (put a 1×1 PNG under `projects/_smoke/`, get it back, confirm an unsigned GET of the object URL is refused).
