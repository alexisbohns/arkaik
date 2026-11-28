# Read-only project sharing — design

**Date:** 2026-11-28 · **Status:** draft, awaiting owner approval

## Intent

A friend signs up (GitHub), creates a hosted project, and maps his app with a
bootstrap run (CLI/MCP + token — already works, nothing to build). He then
wants to **share that one project with the owner, as a reader**: the owner can
browse everything in it, and can change nothing.

This is the first time a second person sees someone else's hosted project. The
tenancy seam was built for it (`006_owners.sql` header: "the moment a second
person shares a project"), but nothing reads roles yet: any member of an owner
can write.

## Goals

- The project owner shares **one project** with a **GitHub username**, from the
  project's settings; sees who has access; revokes in one click.
- An invite works before the invitee has ever signed in to Arkaik — it takes
  effect on their first login.
- The reader sees the shared project in their projects list, marked
  "Shared by <name> · read-only", and can open every surface (map, journeys,
  acceptances, decisions, quality, changelog, export).
- The **server** refuses every write from a reader. Hiding controls is a
  courtesy, not the guard.
- Revocation is immediate (checked on every request).

## Non-goals

- Editor role, transfer of ownership, orgs/teams (`owners.kind = 'org'` stays
  unused).
- Email invites, notifications, invite acceptance step. The friend tells you.
- Share links (anyone-with-the-link). Publik already covers anonymous snapshots.
- Reader access through **API tokens** (CLI / MCP). Tokens stay tied to one
  owner; a reader uses the web app.
- Sharing local (IndexedDB) or seed projects — only hosted `prj_…` projects.

## Anti-goals (a failure even if it "works")

- A reader can write anything — a node, an event, a repo link, an archive, a
  quality/release append — through any route.
- Sharing one project exposes any other project of the same owner.
- A reader can see or manage the project's share list, repo links or tokens.
- A revoked reader keeps seeing fresh data. (A copy already in their browser
  cache is acceptable until the next refetch, which must 404 and drop it.)

## Constraints found in the code

- Sign-in is GitHub only (`auth.ts:36`). Arkaik does **not** store the GitHub
  login: `users.name` is the display name; `accounts.providerAccountId` is
  GitHub's numeric id. So an invite resolves the username to its numeric id via
  GitHub's public `GET /users/{login}` and keys the share on the id (stable
  across username renames). The login is stored too, for display.
- The GitHub **App** is not involved: it only delivers webhooks for linked
  repos and reads PR files with its own installation token. Readers need neither
  the App nor access to the repos.
- Every hosted read is scoped in SQL by `READ_SCOPE`
  (`lib/services/graph/store.ts:378`, `p.owner_id = any($2)`), plus
  `listProjects` / `listProjectAnatomy` and `repos.ts:50`. Writes carry their
  own `owner_id = any(ownerIds)` clauses. A project you can't read is a 404.
- `Caller` (`lib/services/auth.ts:71`) has `userId`, `ownerIds`, `scopes`,
  `via`. Session callers carry every scope.
- The client has no permission flag. Read-only UI exists piecemeal, driven by
  omitted callbacks (`Canvas readOnly`, `NodeDetailPanel` without `onUpdate`,
  `WeighingGroup readOnly`, `StatusTrack` without `onChange`).

## Approaches considered

1. **A `project_shares` table (chosen).** Per-project grants keyed by GitHub
   account id. Reads match "owned by you or shared with you"; writes keep the
   owner-only check untouched. Small, additive, the model teams expect later.
2. **Give each shared project its own owner space and use `owner_members`
   roles.** No new table, but it reshapes how projects are owned and forces
   every write path to start checking roles. Heavy for one feature.
3. **Viewer membership of the friend's whole owner space.** Reuses the role
   column, but shares *every* project, present and future. Rejected by the
   owner: sharing must be per project.

(Share links were dropped: the owner chose invite-by-username.)

## Design

### Data — migration `014_project_shares.sql`

```sql
create table if not exists project_shares (
  project_id          text        not null references graph_projects(id) on delete cascade,
  provider            text        not null default 'github',
  provider_account_id text        not null,   -- GitHub numeric id, as text (matches accounts."providerAccountId")
  login               text        not null,   -- as typed/returned at invite time, for display
  role                text        not null default 'viewer',
  invited_by          integer     not null references users(id) on delete cascade,
  created_at          timestamptz not null default now(),
  primary key (project_id, provider, provider_account_id),
  constraint project_shares_role_check check (role in ('viewer'))
);
create index if not exists project_shares_account_idx
  on project_shares (provider, provider_account_id);
```

`role` exists only so an editor role later is a constraint change, not a
migration of shape. Idempotent (`if not exists`) like its siblings.

### Caller

`Caller` gains `githubAccountId: string | null`. Session callers resolve it
from `accounts` (`provider = 'github'`, `"userId" = userId`) alongside
`resolveOwnerIds`. **Token callers get `null`** — that is what keeps token
access out of scope without a special case.

### Reads

`READ_SCOPE` becomes "owned, or shared with this GitHub account":

```sql
p.id = $1 and (
  p.owner_id = any($2::text[])
  or exists (select 1 from project_shares s
              where s.project_id = p.id and s.provider = 'github'
                and s.provider_account_id = $3)
)
```

Read functions take a small access value (`{ ownerIds, githubAccountId }`)
instead of bare `ownerIds`, so the parameter can't be forgotten at one call
site. With `githubAccountId = null` the `exists` never matches — today's
behaviour exactly. The builder decides the exact signature and how the extra
positional parameter is threaded; every function that uses `READ_SCOPE`
(validators, snapshot, journal pages, quality/weighing folds, export, pollen)
must go through it. **The repo-links listing (`repos.ts`) stays owner-only**
*(builder's call)*: readers don't see or manage the link configuration. Repo
names, PR numbers or paths that already appear inside journal, changelog or
export data are **not** redacted — that is part of "browse everything".

`listProjects` / `listProjectAnatomy` return owned **and** shared,
non-archived projects. Each summary gains:

- `access: "owner" | "viewer"`
- `sharedBy?: string` — only on `viewer` rows: the **inviting user's current
  `users.name`** *(builder's call)*. Never `owners.name`, which was frozen at
  creation as `coalesce(name, email, …)` and could leak an email. With no name,
  fall back to a neutral "another Arkaik user" — never an email.

### Writes

Unchanged SQL: every write stays owner-scoped, so a reader's write can never
land. To answer honestly instead of 404ing a project the reader can see, write
routes return **403 `{ error: "read_only" }`** when the caller can read but does
not own the project. One shared helper decides (owner → proceed; reader → 403;
neither → 404) so every write route uses the same rule — including bundle
import/restore, mutations, journal, weighing, quality, live/release,
screenshots, repos, archive/delete, rename.

### Share management API (owner only, session only)

`/api/graph/projects/[projectId]/shares`

- `GET` → `[{ login, providerAccountId, createdAt }]`
- `POST { login }` → resolves via `GET https://api.github.com/users/{login}`
  (unauthenticated is fine at this volume; a token may be used if one is
  already configured). Responses:
  - 201 with the share; **idempotent** — sharing again returns the existing row
  - 404 `unknown_github_user`
  - 400 `cannot_share_with_self` (the caller's own GitHub id)
  - 409/429-style refusal past a per-project cap (proposed 25, in `limits.ts`)
  - 502 `github_unavailable` when GitHub can't be reached
- `DELETE ?login=` (or by account id) → 204, revokes immediately.

Readers get 403 on all three; strangers 404. Bearer tokens are refused (403) —
sharing is a human act.

### UI

- **Owner, project settings:** a "Share" section on hosted projects only. A
  username field + "Share" button, the list of people with access (avatar via
  `https://github.com/<login>.png`, login, date) with a revoke control, and a
  line saying readers can browse everything but change nothing.
- **Reader, projects list:** shared projects mixed into the list with a
  "Shared by <name> · read-only" chip. No archive/delete/rename on their cards.
- **Reader, inside the project:** the project carries `access: "viewer"`
  through the data layer; surfaces render their existing read-only modes by
  not passing edit callbacks. Hidden for readers: create (⌘K create entries),
  node/edge editing, status and weighing controls, drag/connect on canvases,
  import/restore, archive/delete, repo links, the Share section. Export stays.
  A quiet read-only marker in the project header so the missing controls read
  as intentional.
- If a write slips through a missed control, the 403 `read_only` shows a short
  toast ("This project is shared with you read-only"), not a generic error.

### Revocation and cache

The hosted query persister keeps a copy in the reader's browser. On the next
refetch a revoked reader gets 404; the client must then drop the cached project
and remove it from the list rather than keep showing the stale copy.

### Docs

Update `docs/spec/services.md` § Tenancy (owner scope **or** share), and
`docs/hosted-projects.md` with a "Share a project" step.

## Shipping — a stack of three parts

1. **Persistence + read access:** migration, `Caller.githubAccountId`, the
   access value through every `READ_SCOPE` read, listing with `access` /
   `sharedBy`, share store functions. Tests prove: a reader reads; a stranger
   404s; a reader of project A cannot read project B of the same owner; tokens
   never match shares.
2. **API:** shares routes + the read-only write helper on every write route.
   Tests prove every write route 403s a reader (enumerate them, so a new write
   route without the helper fails a test).
3. **UI:** Share section, list chip, read-only mode across surfaces, 403 toast,
   revocation cache drop. Carries the Lab Note (user-facing).

## Left to the builder

- Exact store function signatures and parameter threading.
- Where the read-only flag lives in the client (context vs prop) — whichever
  makes "forgot to hide a control" least likely.
- The share-count cap value and the precise refusal status.
- Copy wording, within the tone of the surrounding UI.
