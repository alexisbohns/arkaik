---
title: "Spec: Services (Publik & Synk)"
navTitle: "Services"
order: 4
icon: server
---

# Services — Publik & Synk

> Status: **Implemented (M4)** — the free surface is live: `app/api/publik` + `app/api/synk` route handlers, `lib/services/`, Auth.js at `auth.ts`, migrations under `db/migrations/`, and the client sync engine in `lib/sync/`. Basik/Klub monetization (M5) remains unbuilt and is gated behind the Core Product phases (vision.md § Roadmap). This document remains the normative contract.
> The key words MUST, MUST NOT, SHOULD, and MAY are to be interpreted as in RFC 2119.

## Scope

M4 delivers the **free service surface** on arkaik-hosted infrastructure:

| In scope (M4) | Out of scope (M5+) |
|---|---|
| **Publik** — anonymous snapshot sharing with owner-key deletion | Payments, pricing page, Basik/Klub gating (Stripe) |
| **Synk** — accounts + one-way interval JSON backups with 7-day retention | Real-time sync, multi-device merge (Basik/Klub) |
| Tier *enforcement points*, config-driven, defaulting to Synk limits | Server-side ref integrations (Klub differentiator) |
| Inkognito redefined as full-stack self-hosting (see below) | Hosted asset buckets / `pack` upload path |

Three hard boundaries, inherited from [vision.md](../vision.md) and [journal.md](journal.md), that no M4 implementation may cross:

1. **The browser is the source of truth for every tier.** The server stores backups and shares; it is never the system of record. No server-side mutation of bundles beyond validated storage.
2. **No re-projection.** The server never derives a snapshot from a journal or vice versa. It stores what the client sent, verbatim (minus the Publik journal strip below).
3. **No event-sourcing promises.** M4 sync is whole-bundle backup. The journal rides inside the bundle as opaque history; journal-based merge is a Basik/Klub design problem for M5+.

> ### Boundary 1 no longer holds for hosted projects — decision record
>
> **Hosted projects (`graph_projects`, migration 008) deliberately cross boundary 1.**
> For a project in an account, the server *is* the system of record, and it *does*
> mutate bundles: `applyMutation` applies ops under a row lock, and the GitHub App
> promotes acceptance statuses from pull-request events with no browser involved.
>
> This is recorded rather than quietly edited because boundary 1 is load-bearing
> everywhere else, and it still holds everywhere else. Synk and Publik are
> unchanged: they remain backup and share, storing what the client sent. Boundaries
> 2 and 3 are untouched even for hosted projects — the server derives *events from
> the diff it just applied*, which is emission, not re-projection, and there is
> still no merge.
>
> **Why the boundary was worth crossing.** The browser cannot be the system of
> record for a graph that a coding agent in any repository, and a webhook GitHub
> calls, both write to. Keeping it there would have required two-way sync, conflict
> resolution and merge — the M5+ problem boundary 3 defers — to deliver a feature
> whose whole point is that there is one copy.
>
> **What still holds, and is what "validated storage" was protecting.** Every
> server mutation passes the same `validateBundle` the CLI and MCP use, in the same
> transaction, and is refused whole on any error. Every change lands as an ordinary
> journal event with a real actor (`github-app` for the App), so the history says
> what acted. The format stays portable and export is always available: a hosted
> project can be exported and re-imported as a local one at any time.
>
> **The cost, stated plainly:** hosted projects do not work offline. Local-first
> projects still do, and remain the default.
>
> See [hosted-projects.md](../hosted-projects.md) for the how-to and
> [bundle-format.md](bundle-format.md) § References for the promotion rules.

## Backend — Decision Record

**Chosen: Vercel-native.** Next.js route handlers under `app/api/` for compute, **Postgres (Neon via Vercel)** for all storage. No Supabase.

- One store: snapshots are ≤ 5 MB JSON (the app's own import cap), which fits `jsonb` rows comfortably — no blob store needed in M4. Assets travel inside the bundle as data URIs (the only form the app produces today, capped at 2 MB each); a hosted bucket becomes relevant only with M5 asset uploads.
- Auth is **Auth.js (NextAuth v5)** with the Postgres adapter — see Synk below.
- Consequence, recorded honestly: the original "Inkognito = BYO Supabase provider" framing is superseded, because there is no Supabase implementation to point a sovereign user at. Inkognito is redefined below.
- Everything under `app/api/`, `db/`, and `lib/services/` is **AGPL-3.0** (services side of the license split, [toolchain.md](toolchain.md) § Licensing).

**Environment variables** (all server-only, none `NEXT_PUBLIC_`): `DATABASE_URL`, `DATABASE_CA_CERT` (optional, see § Self-hosted Postgres with a private CA), `AUTH_SECRET`, `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET`. The app MUST boot and serve every existing local-first surface when they are unset — services degrade to absent, never break the client-only app.

**Migrations**: plain SQL files in `db/migrations/NNN_name.sql`, applied by a small idempotent runner (`npm run db:migrate`) that records applied migrations in a `_migrations` table. Committed, ordered, append-only — the same files are the self-hosting setup scripts (Inkognito).

## Publik

Anonymous, account-less snapshot sharing. Framing: GitHub Gist for product graphs.

### Protocol

| Endpoint | Auth | Behavior |
|---|---|---|
| `POST /api/publik` | None (rate-limited) | Body: a `ProjectBundle` JSON. Server validates, strips, stores. Returns `201 { id, url, owner_key }` |
| `GET /api/publik/{id}` | None | Returns the stored bundle JSON (`content-type: application/json`) |
| `DELETE /api/publik/{id}` | `Authorization: Bearer <owner_key>` | Deletes iff `sha256(owner_key)` matches. `204` / `403` |
| `POST /api/publik/{id}/report` | None (rate-limited) | Increments `report_count`; over threshold flags for review. `202` |

Server-side rules on `POST`:

- **Validate with `@arkaik/schema`**: `parseBundle` + `validateBundle`. Errors → `422` with the structured findings; warnings pass. The server accepts conformance Levels 0–2, like every consumer.
- **Journal stripped by default, enforced server-side.** The privacy default of [journal.md](journal.md) ("Publik publishes without the journal") MUST NOT depend on client behavior alone: the server removes `journal[]` unless the request explicitly opts in with `?include_journal=true`. History leaking through a forgotten CLI flag is not an acceptable failure mode.
- **Size cap 5 MB** (mirrors the app's import cap) → `413`.
- **`id`**: server-generated, URL-safe, ≥ 10 chars of ≥ 64-bit randomness (unguessable, non-sequential). **`owner_key`**: UUID v4, returned exactly once; the server stores only its SHA-256 hash. Lost key = no deletion path in M4 (account-link recovery is an open question, tracked in vision.md).
- **Rate limiting**: per-IP creation throttle (order of 10/hour) enforced in Postgres — no extra infra dependency. `429` with `retry-after`.

### Storage

```sql
publik_snapshots (
  id             text primary key,
  owner_key_hash text not null,
  bundle         jsonb not null,          -- verbatim post-strip, schema-validated
  schema_version int  not null,
  title          text not null,           -- denormalized from project.title for listings/preview
  size_bytes     int  not null,
  report_count   int  not null default 0,
  created_at     timestamptz not null default now()
)
```

Snapshots are **immutable** — there is no update endpoint; re-publishing creates a new `id`. Retention: no guarantee (per the published disclaimer); M4 keeps snapshots indefinitely but the schema and disclaimer reserve the right to expire.

### Surfaces

- **`/p/{id}` page** (dynamic route, hosted app only): server-fetches the snapshot and renders a *preview* — title, description, node/edge counts, format-level badge, created date — plus an **Import into arkaik** button and the no-retention disclaimer. The import button fetches the JSON client-side and funnels it through the existing `importProject` path (`lib/utils/export.ts`), which already handles validation, timestamp repair, and ID-collision rewriting. **Not in M4**: rendering the full read-only graph server-side — that requires the provider-injection seam (see `docs/rfcs/arkaik-dev.md` blocker #2) and is an enhancement, not a launch requirement. "Anyone with the URL can import and edit a copy locally" is the promise; the preview page fulfills it.
- **In-app Publish action** (project list / project shell): confirmation dialog (what will be public, journal excluded, no retention guarantee) → on success shows the URL and the owner key **once**, with copy buttons and a "save this key" warning.
- **CLI `arkaik push`** (the Phase-4 command reserved in [toolchain.md](toolchain.md)): `arkaik push [path]` = validate → pack `--no-journal` → `POST /api/publik` → print URL + owner key. `arkaik push --delete <id> --key <owner_key>` = `DELETE`. `--include-journal` forwards the explicit opt-in. No update verb — immutability above.

### Moderation

Minimal but real: the `report` endpoint + `report_count` threshold flag, an admin deletion path (direct SQL or a maintenance script — no admin UI in M4), and a published contact route for takedowns in the site footer/docs. This resolves the vision's "Publik moderation" open question at the *process* level; tooling can grow later.

## Synk

Accounts plus one-way interval backups of local projects. The tier's own definition (vision.md § Infrastructure): **"Backup service only"** — deliberately not a database-of-record.

### Auth

**Auth.js (NextAuth v5)**, Postgres adapter, **GitHub OAuth** as the launch provider (the audience is developers; email magic-links need an email vendor and can follow). Sessions: Auth.js defaults (JWT). The adapter owns `users` / `accounts` / `sessions` tables; arkaik adds:

```sql
alter table users add column tier text not null default 'synk';
```

### Backup protocol

| Endpoint | Auth | Behavior |
|---|---|---|
| `PUT /api/synk/projects/{projectId}` | Session | Body: full bundle (journal embedded). Validates, enforces limits, stores a backup version. `201`, or `200 { deduped: true }` |
| `GET /api/synk/projects` | Session | Lists the caller's backed-up projects (latest backup metadata each) |
| `GET /api/synk/projects/{projectId}/backups` | Session | Lists retained backup versions (id, created_at, size, content hash) |
| `GET /api/synk/backups/{backupId}` | Session | Returns the bundle JSON for restore |
| `DELETE /api/synk/projects/{projectId}` | Session | Removes the project and all its backups from the server |

Rules:

- **Authorization is by ownership**: every row carries `user_id`; every query filters on the session's user. (App-layer authorization replaces the RLS concept from the superseded Supabase framing — same guarantee, enforced in one place.)
- **Content-hash dedupe**: the client serializes with `serializeBundle()` (canonical form — deterministic bytes) and sends `sha256` alongside; if it equals the latest stored hash, the server records nothing. Canonical serialization is what makes "did anything change?" a byte comparison.
- **Journal included.** Backups are the user's private data; unlike Publik there is no strip. A restored backup round-trips history intact.
- **Retention**: backups older than 7 days are pruned **on write** (no cron dependency), except the newest backup per project, which is never pruned regardless of age.
- **Limits** (see Tier Enforcement): Synk = 1 project, ~250 entities (nodes + edges). Violations → `403` with a structured `{ limit, actual, tier }` body the client can render.

### Client sync engine

- **Provider-injection seam** (prerequisite): introduce `getProvider()` and a mutation-notification channel on the provider (a lightweight `subscribe(cb)` that fires after each successful mutation transaction). This is the same seam `docs/rfcs/arkaik-dev.md` calls for — built once, serving both.
- **`SyncManager`** (`lib/sync/`): on mutation notification, debounce **~60 s** (the "interval backup (~1 min)" promise), then `exportProject` → canonical serialize → hash → `PUT`. Also: a manual "Back up now" action, and visible per-project status (backed up · pending · error · limit-exceeded).
- **One-way, up.** Restore is an explicit user action (pick a version → import as local project, existing collision handling applies). The engine MUST NOT write server state into the local store unprompted.
- **Lokal → Synk conversion** (the vision's "primary conversion funnel"): after first sign-in, existing local projects are offered for backup with one click each — the data never moves, it *gains* a backup. No migration of storage, no account-gating of local features.

## Hosted Graph Projects

The Klub tier's database-of-record for a project's graph — where Synk stores *backups* of a local project, this holds the authoritative snapshot and journal, and agents write to it over HTTP (`db/migrations/008_graph_projects.sql`; `lib/services/graph/store.ts` is the only module that touches those tables).

### Machine auth

One seam answers "who is calling?" for every route: `getCaller()` in `lib/services/auth.ts`.

- **Two kinds of caller.** An interactively signed-in human (Auth.js session) or a machine holding a bearer token (`Authorization: Bearer …`, minted in project settings and stored hashed in `api_tokens`).
- **Scopes.** `graph:read` and `graph:write` are the agent plane; `synk` is the backup API. Three append-only scopes exist for credentials that live in a public repository's CI secrets, and none is a default: `quality:append` opens `…/quality/events` for a batch of trips, `release:append` opens `…/live` (issue #424), and `screenshot:append` opens `…/screenshots` for a batch of CI screenshot URLs. A token carries the scopes it was minted with; a session caller carries all of them — scopes exist to limit machines, not people. A caller without the scope gets `403 { error: "insufficient_scope", required }`. The three append doors name their append scope in `required` — the narrowest one that opens them — and `…/quality/events` names `graph:write` instead once it has parsed a batch that holds more than trips.
- **Owner scoping, not user scoping.** Every write statement filters on the caller's owner ids (`lib/services/owners.ts`), so shared ownership works and a project belonging to another owner is `404`, never `403` — the API cannot be used to probe for project ids. A **read** is scoped by owner ids *or* a share (below).

### Tenancy: owned, or shared read-only

An owner can share a hosted project with another person **by GitHub account, read-only** (`db/migrations/014_project_shares.sql`, `lib/services/graph/shares.ts`). The model is deliberately small.

- **Reads are owned *or* shared.** The read scope (`READ_SCOPE` in `store.ts`, driven by a `ReadAccess` value from `lib/services/graph/access.ts`) matches a project the caller owns, or one with a `project_shares` row addressed to the caller's GitHub account. It covers every read in the Read contract below, the conditional `304` path included — a reader's `If-None-Match` answers exactly as the owner's does — and an archived project reads only for its owner: archiving is the owner's delete, so its readers lose it (reads, the listing and the conditional path all answer as for a stranger). `GET /api/graph/projects` lists both, each row carrying `access: "owner" | "viewer"`; a viewer row also carries `sharedBy`.
- **Writes are owner-only.** Writes keep taking bare `ownerIds`, so a share can never carry one. A reader who attempts any write gets `403 { error: "read_only" }` — not a `404`, because they can already see the project. `refuseReaderWrite` (`lib/services/graph/write-guard.ts`) is the first thing every write handler does after its scope check and before any body parse; a source-asserting test fails the build if a write verb is added without it. The repo-link routes (`…/repos` GET, POST and DELETE) refuse a reader too: the listing stays owner-only.
- **A stranger is still a `404`.** A project the caller neither owns nor has been shared gets `404 { error: "not_found" }`, never `403`, so the API cannot be used to probe for ids.
- **Tokens never match shares.** A share is addressed to a GitHub account id, and a bearer-token caller always carries `githubAccountId: null`. An agent token therefore reads and writes exactly what its owner's ids reach, and nothing shared — and a token holder cannot widen who reads a project (see `session_required` below). Internal callers that act as the owner (the GitHub webhook, the PR planner) use `ownerOnly(ownerIds)`.
- **A share is keyed on GitHub's numeric account id, not the login.** `(project_id, provider, provider_account_id)`, where the id is the same text as `accounts."providerAccountId"`. A rename on GitHub moves nothing, and an invite made before the invitee ever signed in works the moment they first do (the project appears in their first listing). The only `role` is `viewer`.
- **`sharedBy` is the inviter's *current* `users.name`**, or `"another Arkaik user"` when they have none — never an email, never the owner's display name.

| Endpoint | Who | Behavior |
|---|---|---|
| `GET /api/graph/projects/{id}/shares` | owner, session | `{ shares }` — each with `providerAccountId`, `login`, `createdAt` |
| `POST /api/graph/projects/{id}/shares` | owner, session | `{ login }` — share with a GitHub user. `@Alice `, `alice` and `ALICE` all resolve to the same account (the lookup returns GitHub's canonical casing and numeric id), so a repeat is idempotent. `201 { share }` when new, `200 { share }` when already shared |
| `DELETE /api/graph/projects/{id}/shares?account=<providerAccountId>` | owner, session | Revoke. `204`; takes effect on the reader's next request |
| `GET /api/graph/projects/{id}/access` | `graph:read`, session or token | `{ access: "owner" }` or `{ access: "viewer", sharedBy }` — what the app uses to tell a reader from an owner |

Refusals on the shares routes (all bodies are `{ error, message? }`):

| Status | `error` | When |
|---|---|---|
| `401` | `unauthorized` | no caller |
| `403` | `session_required` | a bearer token (any scope) — share management is a human decision |
| `404` | `not_found` | a stranger, a missing project, or `DELETE` of an account that is not shared |
| `403` | `read_only` | a reader on any shares route (GET, POST or DELETE): they can see the project, not manage who else does |
| `400` | `invalid_json`, `invalid_login`, `invalid_account` | an unreadable body, a string that cannot be a GitHub login, or `DELETE` without `?account=` |
| `404` | `unknown_github_user` | GitHub has no such login, or the login is an organization (only a person can sign in and read a share) |
| `502` | `github_unavailable` | GitHub answered with a rate limit, a 5xx, or nothing within five seconds — retry, it does not mean the user is missing. The lookup authenticates with the inviting owner's own GitHub sign-in token first, then the optional `GITHUB_TOKEN`, then none; an authenticated `401` is retried once unauthenticated |
| `400` | `cannot_share_with_self` | the login is the caller's own GitHub account |
| `409` | `share_limit` | the project already has 25 shares (`MAX_SHARES_PER_PROJECT`) |

Invites are serialized per project, so the cap holds under concurrent requests. The lookup (`lib/services/github/users.ts`) takes one injectable `fetch`, so no test reaches the real API.

### Write path

| Endpoint | Scope | Behavior |
|---|---|---|
| `POST /api/graph/projects/{id}/mutations` | `graph:write` | **The** graph write path: a batch of typed ops applied atomically, journalled, version bumped |
| `PUT /api/graph/projects/{id}/bundle` | `graph:write` | Wholesale restore — snapshot and journal replaced together |
| `PATCH /api/graph/projects/{id}` | `graph:write` | Project-level fields only (title, description, version, metadata) — deliberately cannot touch nodes or edges |
| `DELETE /api/graph/projects/{id}` | `graph:write` | Archive (`archived_at`); leaves the listing, stays readable by its owner — its readers lose it at once (a 404, like a revoked share) |
| `POST /api/graph/projects/{id}/quality/events` | `graph:write` (`quality:append` suffices for a batch of trips only) | Journal-only quality events, five whitelisted types: the finding decisions `quality.finding.resolved`/`accepted`, `quality.signal.tripped`, and a hosted scoped re-audit's `quality.assessment.scored` and scoped `quality.audit.completed` (issue #473) — no snapshot change, no version bump. All-or-nothing; refusals name each entry's `index` and `reason` (`lib/services/graph/quality-events.ts`) |
| `POST /api/graph/projects/{id}/journal` | `graph:write` | The backlog: journal-only `idea.proposed` and `request.filed` events, the two an MCP `propose_idea` / `file_request` writes, and no other type (a 400 names the two) — no snapshot change, no version bump. The envelope is **stamped by the server**: a fresh ULID `id`, `ts`, and `actor` (`arkaik-agent` for a token, `arkaik-app` for a session); a body carrying `id`, `ts` or `actor` is a 400. Every entry goes through `planBacklogEvents` (`packages/schema/src/backlog-events.ts`): the zod schema every writer uses, and a `node_id` that must name a node of the project (stricter than the bundle validator, which also accepts a node the journal once created). All-or-nothing, at most 50 entries, body capped at 256 KB (`413`); a refusal is a 422 naming each entry's `index`, `reason` (`invalid_entry` or `unknown_node`) and `detail`. A `stake_ids` entry that names no node is a warning in the 200's `warnings`, as in the validator. The `200` returns `{ events, warnings }`, and an event's `id` is the `signal_id` `qualify_signal` and `promote_signal` take. A server from before this route answers 405 (the journal route had only its `GET`), and the MCP store refuses with `remote-unsupported` on it |
| `POST /api/graph/projects/{id}/weighing/events` | `graph:write` (no narrower scope: an assessment outranks the ones before it) | Journal-only weighing events, two whitelisted types: `weighing.assessment.recorded` and `weighing.set.saved` (docs/rfcs/weighing.md) — no snapshot change, no version bump. Every entry goes through `planWeighingEvents`, the gate the browser provider and the MCP tools share; all-or-nothing (atomic in the store too: one transaction), refusals name each entry's `index`, `reason` and `detail`. The planner holds every structural rule — an integer level, a confidence 0-3, `evidence` non-blank and at most 2,000 characters, `refs` at most 50 of 200, `model` / `run` / `commit` at most 200 each — and the body is capped at 256 KB (`413` past it). The scorer is **stamped from the caller** — a session is `human`, a token `agent` acting on behalf of its owner (`scorer.on_behalf_of`, an opaque user id) — and a body carrying `scorer`, `basis` or `ts` is a 400. The project `GET` folds these events over `snapshot.weighing`, and the bundle ETag's count covers them (`BUNDLE_FOLD_TYPES`) |
| `POST /api/graph/projects/{id}/live` | `graph:write` or `release:append` | The deployment door (issue #424): `{ entries: [{ node_id, platform, detail? }] }` marks each acceptance `live` on that platform and nothing else — `platform` required, acceptances only, never the base status. An ordinary mutation (`applyMutation`: lock, validators, version bump) landing as `node.status_changed` with `platform`, the entry's `detail` and actor `arkaik-ci` (`arkaik-app` for a session). All-or-nothing refusals (`unknown_node`, `not_acceptance`, `archived` (base status or the platform's own entry), `platform_not_applicable`) are 422; `already_live` is a 200 under `skipped`, so a re-run writes nothing (`lib/services/graph/live.ts`). No `If-Match`: the plan is computed from a read outside the lock, so a version conflict re-reads and re-plans up to three times before answering 409 — a retry can only converge (`already_live`) |
| `POST /api/graph/projects/{id}/screenshots` | `graph:write` or `screenshot:append` | The screenshot door (spec 2026-11-01): `{ entries: [{ node_id, platform, format?, url, commit, order, detail? }] }` records a CI screenshot URL for each slot and nothing else — views and acceptances only, `https` only, `source` forced to `ci`. One `record_screenshot` op per entry through `applyMutation`, landing as `screenshot.recorded` with actor `arkaik-ci`. A slot is a platform, or one `format` (`mobile`, `desktop`) of `web`: an entry without `format` is the plain platform slot, exactly as before, and the batch may hold each slot once (`V-home@web`, `V-home@web:mobile`, `V-home@web:desktop` are three). A `format` that is not a known id is a 400 shape error; a known one on a platform other than `web` is a refusal. Applied, skipped and refused entries echo the `format` only when the entry had one. Refusals (`unknown_node`, `not_shot_bearing`, `platform_not_applicable`, `format_not_applicable`, `invalid_url`) are an all-or-nothing 422; `stale_order` (below the slot's own `ci_order` watermark; mobile and desktop keep separate ones) and `unchanged` are 200 skips that write nothing, so a re-run or an out-of-order run is harmless (`lib/services/graph/screenshots.ts`). Same no-`If-Match`, re-plan-on-conflict posture as `…/live` |

Rules:

- **`If-Match` is strong, and it is the snapshot `version`** (a bigint, returned as a string in the project GET's JSON body). A stale version writes nothing: `409` on `…/mutations`, `412` on `PUT …/bundle` (a known, deliberate inconsistency, documented at the mutations route). `PUT …/bundle` *requires* the header — `428` when it is absent.
- **`PUT …/bundle` also takes a journal-aware `If-Match`: `"<version>.<eventCount>"`.** A journal-only append (`appendJournalEvents`: a Lab Note's `deliverable.shipped`, backlog, quality and weighing events, live delivery) does not bump the version, so a bare version cannot see one land between the caller's read and its PUT — and the PUT's journal replace would delete it. The composite matches only when the stored journal still holds exactly `eventCount` events; otherwise `412`, whose body carries `current` and `eventCount`. Sound because between two version bumps the journal only grows (the restore is its one deleter, and it bumps the version), and an append takes a share lock on the project row, so none can commit inside a restore's transaction. A bare version keeps working, blind spot included; the raw bundle editor sends the composite.
- **A weak validator in `If-Match` is refused, never applied.** `PUT …/bundle` answers `400 if_match_unsupported` (`classifyIfMatch` in `lib/services/graph/restore.ts` treats `W/…`, `*` and comma lists as unsupported shapes); on `…/mutations` a `W/"…"` cannot equal a decimal version and lands as a `409`. This is what makes the weak read validators below safe to hand out.
- **The version bumps on every snapshot write and never on a journal-only append.** An appended `deliverable.shipped` or quality event grows the journal while the snapshot — and the version every writer is racing on — stands still.

### Read contract

| Endpoint | Body | Read validator |
|---|---|---|
| `GET /api/graph/projects` | `{ projects }`: id, title, `nodeCount`, `edgeCount`, dates, and `anatomy` — species and platform counts plus the journal's events per `YYYY-MM` month (last 13), `lastAt` and `total` (`lib/data/project-anatomy.ts`). The anatomy is a separate statement; if it fails the list still answers, without it | none |
| `GET /api/graph/projects/{id}` | The bundle with quality decisions and hosted scores folded in, plus `version` | `W/"<version>.<folded quality event count>"` |
| `GET /api/graph/projects/{id}/nodes` | `{ nodes }` | `W/"<version>"` |
| `GET /api/graph/projects/{id}/edges` | `{ edges }` | `W/"<version>"` |
| `GET /api/graph/projects/{id}/journal` | `{ journal }`, server order | `W/"<version>.<event count>"` |
| `GET /api/graph/projects/{id}/journal/stats` | `{ stats: { total, releases: [{ version, eventCount }] } }` — the event total and each release's changelog size | `W/"<version>.<event count>"` |
| `GET /api/graph/projects/{id}/journal/page?before=&limit=&families=` | `{ page: { events, next } }`, newest first in `(ts, id)` order | `W/"<version>.<event count>.<page tag>"` — the page tag is a hash of the canonical `before`, `limit` and `families` |
| `GET /api/graph/projects/{id}/export` | `{ bundle }` with the journal embedded | `W/"<version>.<event count>"` |
| `GET /api/graph/projects/{id}/pollen?after=&limit=` | `{ pollen }`, one page of the projected journal | `W/"<version>.<event count>.<page tag>"` — the page tag is a hash of `after` and `limit` |

- **Every read answers with `ETag`, `Cache-Control: private, no-cache` and `Vary: Authorization`** — on the `200` and on the `304` alike. `private` because every body depends on who is asking (the owner, or a reader of a project shared with them; see [Tenancy](#tenancy-owned-or-shared-read-only)), `no-cache` because a client must revalidate rather than reuse blind, `Vary` because a bearer token selects the owner.
- **`If-None-Match` earns a bodiless `304`.** The comparison is weak (RFC 9110 § 8.8.3.2): a case-insensitive `W/` on either side is ignored, `*` matches any representation that exists, and a comma list matches on any member. A matching conditional read costs the auth queries plus one validator statement — no snapshot is loaded, nothing but headers is written.
- **The validators are weak on purpose.** Marking them weak is what makes a client that echoes a read ETag into `If-Match` fail loudly (see the Write path) instead of silently writing against a version it never read.
- **Each route validates on exactly what its body depends on.** `/nodes` and `/edges` move only when the snapshot does. `/journal` and `/export` move on every appended event. The bundle GET counts *the quality events it folds only* — the two finding decisions and `quality.assessment.scored` (`QUALITY_FOLD_TYPES`), because a merged PR's `deliverable.shipped` must not turn the next map revalidation into a multi-megabyte `200`.
- **Counts, not `max(seq)`.** Journal appends are not transactional, so two concurrent appends can commit out of `seq` order and a max taken between them would never learn about the earlier row. A count moves on every commit whatever the order, and the only deleter (a bundle restore) always bumps the version. It also keeps the platform-wide `bigserial` out of a tenant-visible header.
- **An archived project still reads — for its owner.** Only the writes refuse it there; a reader of a shared project loses it on archive, since the share branch of the read scope requires `archived_at is null`. A conditional read answers `304`/`200` for exactly the projects an unconditional read answers `200` for — otherwise an archived project would start `404`ing the moment a client revalidated.
- **`?types=` projects the journal read.** `GET …/journal?types=a,b` — repeatable and comma-separated (`?types=a&types=b` is the same request), tokens trimmed, empties dropped, deduped and sorted into a canonical list. No projection, an empty one, or an unknown type are all valid: the first two mean the whole journal, the third answers an empty list with `200`, so a client reading a forward-compatible event type never breaks against an older server. More than **32 distinct types** is `400 { error: "invalid_types" }` — fail closed, because a silently truncated list would answer with a subset the caller cannot detect. The projection belongs to `/journal` alone: `/nodes`, `/edges`, `/journal/stats`, `/journal/page` and `/export` ignore the parameter entirely, since `/export` builds an interchange bundle and a bundle missing most of its history would restore as data loss.
- **`/journal/stats` counts with the browser's code.** The Overview's aggregate is `computeReleaseEventCounts` from `@arkaik/schema` — the same projection the page ran over the whole journal — not a SQL window, because a release's window follows `(ts, id)` order, a re-tagged version resolves to its latest marker, and a platform-scoped release counts only events touching that platform's nodes. Each row leaves Postgres reduced to `RELEASE_COUNT_EVENT_FIELDS`, and node platforms are read from the snapshot only when some release is platform-scoped. It shares `/journal`'s validator: an append moves the total, and node platforms move only with the version.
- **`/journal/page` pages in time order, not arrival order.** It is the History page's read and the SQL twin of `pageJournal` in `@arkaik/schema`: newest first by `(ts, id)` — `orderEvents`' order reversed — keyset-paged on migration 012's `graph_events_project_time_idx`, whose expressions `getJournalPage` must spell exactly. Not `seq`: an append minted with an earlier timestamp (a merged PR's deliverable) arrives late but happened early, and History shows it where it happened. Event ids are unique per project, so the cursor is `[ts, id]` as JSON; `next` is what to send back as `before`, `null` on the last page. `families` filters by the History chips' type prefixes (`JOURNAL_FAMILIES`); a type no family claims appears only unfiltered. Every parameter fails **closed** with a `400` (`invalid_cursor`, `invalid_limit` outside 1–500, `invalid_families`) — a closed vocabulary of six is a typo, not a forward-compatible type, and a clamped limit would hand back a page the caller did not size for. Default limit 100.
- **A projection carries the whole journal's validator.** One aggregate per project rather than one per projection: an append of a type a projection does not carry still invalidates it. A superfluous `200` is cheap; a missed one would leave a page rendering history that no longer exists.
- **A `304` is never an existence oracle.** The validator statement is scoped exactly like the body load, so another owner gets `404` whatever it sends, `*` included.

### Hosted assets (screenshots)

Spec: [2026-12-19 hosted screenshot storage](../superpowers/specs/2026-12-19-hosted-screenshot-storage-design.md). Optional: without `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` and `BUCKET_NAME` both routes answer `503 { error: "assets_unavailable" }` and nothing else changes.

| Endpoint | Auth | Behavior |
|---|---|---|
| `POST /api/graph/projects/{id}/assets` | `graph:write` or `screenshot:append`; owners only (a reader gets `403 read_only`, anyone else `404`) | Raw image body, ≤ 4 MB (`413`). Type from magic bytes: PNG, JPEG, WebP, GIF, else `415`. Stored private at `projects/{id}/{sha256}.{ext}`. `201 { id, url, bytes, content_type }`; `url` is the read route below on the request's origin. Bucket failure `502` |
| `GET /api/graph/projects/{id}/assets/{sha256}.{ext}` | `graph:read`; owner or share reader | Streams the object. `Cache-Control: private, max-age=31536000, immutable`, `ETag: "<sha256>"` (a match is a `304` without asking the bucket), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`. Content type from the id, never the bucket. Stranger, malformed id and missing object are the same `404` |

- **No URL that works on its own.** No presigned GET, no public ACL: the bucket (OVH Object Storage in production, any S3 API works) is only ever reached with the server's credentials. Requests are SigV4-signed with `aws4fetch` against `URL_PREFIX` (the bucket's virtual-hosted base) or, without it, path-style `S3_ENDPOINT/BUCKET_NAME`.
- **Publik snapshots do not carry these images.** An anonymous reader of `/p/…` cannot pass the read route, so the preview shows its placeholder. If public links ever need screens, they get a copy owned by the snapshot, never the original object made public.
- **Objects are never deleted.** Content addressing makes an upload idempotent and lets journal history keep pointing at old shots. No per-project quota yet.

## Pollen Feed

`GET /api/graph/projects/{projectId}/pollen?after=<id>&limit=<n>` — the
project's journal projected to pollen envelopes (the Ariko federation
contract; the normative document lives in the ariko repo as `docs/POLLEN.md`,
its reference validator vendored at `lib/pollen/contract.ts` with the
conformance fixtures at `tests/fixtures/pollen/`).

- **Opt-in**: served only when `project.metadata.pollen.plant` is set
  (project settings → Federation); otherwise the same `not_found` a missing
  project produces, so the feed cannot be used to probe for ids either.
- **Auth**: `graph:read`, owned or shared read-only — identical to `…/journal`.
- **Order & cursor**: journal server order. `after` is the last pollen id the
  consumer processed; an unknown `after` answers **410 Gone** (drop the
  cursor, rebuild from the start). `limit` defaults to 100, capped at 200.
  An empty array means caught up.
- **Mapping (v1)**: `deliverable.shipped` → `shipped` (re-appends emit a
  `corrects` ref to the first occurrence's envelope), `release.tagged` →
  `release.tagged`, `decision.status_changed` into `approved` → `decided`.
  Everything else is not exported. An event the contract cannot express is
  skipped and logged, never a 500.
- **Rebuilds**: a bundle restore replaces the journal wholesale; surviving
  event ids keep their envelope ids (ULIDs are preserved), vanished cursors
  get the 410. This is the contract's coordinated-rewrite case.
- **Conditional**: every answer carries the read headers above with the
  validator `W/"<version>.<event count>.<page tag>"` — the journal's
  validator plus a hash of this page's `after` and `limit`, so a consumer
  that stores one ETag beside one cursor can never earn a 304 for one page
  with the tag of another. A matching `If-None-Match` answers a bodiless
  **304** from the auth queries, one access-scoped statement (validators and
  plant slug together, so a feed-less project still 404s and `*` is no
  existence oracle) and one index lookup for the cursor; neither the bundle
  nor the journal body is read. The cursor check runs **before** the
  conditional answer: an unknown `after` is 410 whatever the header says,
  `*` included, because a gone cursor is not a representation to be
  unmodified from. A 200 loads only what the projection reads — node
  `{ id, title }` pairs and the events of the three projected types — never
  the whole bundle or the whole journal.

The webhook's Lab-Note half feeds this: a merged PR of a linked repository
whose body carries a `## Lab Note` section lands one `deliverable.shipped`
event (full note under `lab_note`, actor `github-app`) per linked project,
idempotent by content — see [journal.md](journal.md) § Event Vocabulary and
`lib/services/github/lab-note.ts`.

## Arkademy

The Arkademy's library — its tools, example companies, entities and uses — is
one versioned JSON document in Postgres, uploaded by hand with
`npm run arkademy -- publish` from a folder git ignores. The shape is
`lib/arkademy/schema.ts` (zod, strict: an unknown key is an error), checked
with `validateArkademyDocument` (`lib/arkademy/validate.ts`); the operator
guide is `docs/arkademy.md`.

### Storage

```sql
arkademy_documents (
  version        int  primary key check (version > 0),
  format_version int  not null,
  document       jsonb not null,
  sha256         text not null,            -- of the canonical JSON text uploaded
  size_bytes     int  not null,
  note           text,
  restored_from  int  references arkademy_documents (version),
  uploaded_at    timestamptz not null default now()
)
```

Append-only (migration 013): the current document is the highest `version`;
a publish and a rollback each insert a row, and every version is kept.

### Protocol

`GET /api/arkademy` — public, no parameters, not rate-limited.

| Lookup | Status | Body | `Cache-Control` |
|---|---|---|---|
| ready | 200 | `{ "version", "uploaded_at", "format_version", "document" }` | `public, max-age=60, s-maxage=60, stale-while-revalidate=60` |
| ready, `If-None-Match` matches | 304 | none | same |
| empty table | 404 | `{ "error": "no_document", "message" }` | `public, max-age=60, s-maxage=60` |
| no `DATABASE_URL` | 503 | `services_unavailable` | `no-store` |
| newest row fails this build's schema | 500 | `{ "error": "document_invalid", "message" }` | `no-store` |
| Postgres failed, or did not answer within 5 s | 500 | `{ "error": "internal_error", "message" }` | `no-store` |

- Every 200 and 304 carries
  `ETag: W/"arkademy.<version>.f<format>.s<schema revision>"`
  (`ARKADEMY_FORMAT_VERSION`, `ARKADEMY_SCHEMA_REVISION`), so a client holding
  a tag from a build with another format or schema gets the body again;
  `If-None-Match` is compared weakly (`ifNoneMatchSatisfied`, as for the
  hosted reads).
- The body's `document` is the validated document — upgraded to the current
  format when the row is older — not the stored bytes. Response keys are
  snake_case; the document keeps its own camelCase.
- **One loader, two readers.** `getArkademy` (`lib/services/arkademy.ts`) is the
  contract: the Arkademy pages call it in-process and the route wraps it. In
  production it reads through Next's data cache (`unstable_cache`, key
  `["arkademy-current", "format-<format>", "schema-<revision>"]`, tag
  `arkademy`, 3600 s), so at most one refill an hour reaches the
  scale-to-zero database whatever the traffic — which is why there is no rate
  limiter, whose Postgres write per request would cost exactly what the cache
  saves. The key carries the format and the schema revision, so a deploy that
  changes either never serves an entry an older build stored. A thrown error
  is never cached. In development it reads Postgres directly.
- **A bounded read.** The library's one query runs through `queryWithin`
  (`lib/services/db.ts`) with `ARKADEMY_READ_TIMEOUT_MS` (5 s), connection
  included, on a connection of its own that is destroyed at the deadline: a
  database that accepts and never answers ends in the `error` lookup, uncached,
  instead of hanging the page. The pool's other users keep no timeout.
- **Making a write live.** `POST /api/arkademy/revalidate` expires the
  `arkademy` tag at once (`revalidateTag("arkademy", { expire: 0 })`): the
  next read refills from Postgres rather than serving the old entry while it
  refreshes. The upload script calls it after a publish or a rollback when
  `ARKADEMY_SITE_URL` and `ARKADEMY_REVALIDATE_SECRET` are set. Without it, a
  write waits for the hour, plus one request, plus the CDN window.

`POST /api/arkademy/revalidate` — not public: `Authorization: Bearer
<ARKADEMY_REVALIDATE_SECRET>`, compared in constant time. No body.

| Case | Status | Body | `Cache-Control` |
|---|---|---|---|
| `ARKADEMY_REVALIDATE_SECRET` unset on the deployment | 404 | none | `no-store` |
| missing or wrong bearer token | 401, `WWW-Authenticate: Bearer` | `{ "error": "unauthorized", "message" }` | `no-store` |
| the tag is expired | 204 | none | `no-store` |

## Tier Enforcement Points

M4 builds the sockets Basik/Klub will plug into, and nothing else:

```ts
// lib/services/limits.ts — server-side source of truth
export const TIER_LIMITS = {
  synk:  { projects: 1,        entities: 250,      retention_days: 7  },
  basik: { projects: 3,        entities: 1000,     retention_days: 30 },
  klub:  { projects: Infinity, entities: Infinity, retention_days: Infinity },
} as const;
```

Enforcement lives in exactly two places: the `PUT` backup handler (projects + entities) and the prune step (retention). `users.tier` selects the row; M4 has no path that sets it to anything but `synk`. M5's billing work flips a column — it does not touch enforcement.

## Inkognito — Redefinition

The original framing ("local-first backed by the user's own Supabase project") assumed a hosted Supabase implementation to mirror. With the Vercel-native decision there is none, and maintaining a second, Supabase-specific backend solely for the sovereign path would fork every services feature forever.

**Redefinition: Inkognito is full-stack self-hosting.** The app and services are AGPL — the sovereign path is to deploy them:

- Deploy the repo (Vercel, or any Node host) + any Postgres (Neon, RDS, **or Supabase's Postgres** — the SQL is plain Postgres, so a Supabase project still works as the database).
- `db/migrations/*.sql` are the release-aligned setup/migration scripts the vision promised, keyed to releases; `schema_version` handles bundle-format migrations independently.
- Sovereignty comes from owning the deployment, not from a bespoke provider: same code, same features (minus arkaik-operated AI), zero arkaik infra involvement.

This supersedes issues #49 (SupabaseProvider) as originally framed. What remains true from that framing: the `DataProvider` seam stays backend-agnostic, and nothing in M4 precludes a future third-party provider implementation if demand exists.

### Self-hosted Postgres with a private CA

A Postgres on Coolify, or on any box that issues its own certificates, signs its TLS certificate with that box's own CA. No system trust store knows that CA, so a plain `?sslmode=require` URL fails with `unable to verify the first certificate`.

Set **`DATABASE_CA_CERT`** to the CA certificate's PEM text. A Coolify host keeps it under `/data/coolify/ssl/`. Literal `\n` escapes are accepted for single-line env stores; a base64-encoded copy is not.

Every `pg` client then verifies the server against that CA only, chain and host/IP both. That covers the app's pool, the migration runner and the scripts, all through `db/pg-config.js` and its twin `pgConfig` in `lib/services/db.ts`.

The URL's own ssl parameters are dropped, because node-postgres lets them override the config. Unset, the URL is used as-is.

Turning verification off (`rejectUnauthorized: false`) is never the answer. It keeps the traffic encrypted but lets anyone on the path pose as the database and collect its password.

The app connects with its **own role**, never the superuser. As the superuser, once:

```sql
CREATE ROLE arkaik_app LOGIN PASSWORD '…';  -- a long random one
ALTER DATABASE arkaik OWNER TO arkaik_app;
\c arkaik
ALTER SCHEMA public OWNER TO arkaik_app;
REVOKE CONNECT ON DATABASE arkaik FROM PUBLIC;
GRANT CONNECT ON DATABASE arkaik TO arkaik_app;
```

### Moving to another Postgres

`npm run db:copy` copies a whole arkaik database from `SOURCE_DATABASE_URL` to an empty `TARGET_DATABASE_URL`, verifying the target against `TARGET_CA_FILE`. It dumps with `--no-owner`, so connect to the target as the app role and that role owns everything restored. It then restores in one transaction and compares every table's row count and the `_migrations` ledger. The header of `scripts/db/copy.js` has the details.

Rehearse it against a scratch database first. Then cut over:

1. Pause writes.
2. Run the final copy, or `--verify-only` after it.
3. Swap `DATABASE_URL` and `DATABASE_CA_CERT` in the deployment, and `PROD_DATABASE_URL` in the repository secrets.
4. Redeploy, then keep the old database read-only until the new one has proved itself.

## Security & Privacy

- Owner keys and session secrets are never logged; owner keys stored only as SHA-256 hashes.
- All SQL through parameterized queries; all inbound bundles through `@arkaik/schema` validation before touching storage.
- Publik strips journals server-side by default (above) — private history requires explicit opt-in to leak.
- Account deletion removes the user row and cascades to all backups (`on delete cascade`).
- The client never receives another user's rows: every Synk query is user-scoped; Publik reads are by unguessable id only (no listing endpoint).

## CI Additions

The workflow gains a services job: Postgres service container, `npm run db:migrate` against it (migration integrity check), and API integration tests (route handlers invoked against the migrated schema — Publik create/fetch/delete/strip, Synk auth-required/limits/dedupe/retention). The existing generated-artifact drift gate is unaffected; there are no generated SQL artifacts in M4.

## Open Questions

- [ ] Publik owner-key recovery: account-link fallback once Synk accounts exist (a signed-in publisher could bind snapshots to their account)?
- [ ] Publik abuse posture beyond rate limiting: do we need proof-of-work or captcha if scripted publishing appears?
- [ ] Synk backup encryption at rest beyond Postgres defaults — is client-side encryption worth the key-management UX cost for a backup tier?
- [ ] `arkaik push --to synk` (CLI backups into an account) needs a device-token auth flow — M5 with Basik/Klub, or earlier?
