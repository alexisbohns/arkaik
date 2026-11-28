# Read-only Project Sharing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A hosted project's owner shares it, by GitHub username, with someone who can then browse it read-only, and whose every write the server refuses.

**Architecture:** There is a new `project_shares` table, keyed by GitHub numeric account id. Store reads take a `ReadAccess` value `{ ownerIds, githubAccountId }` instead of bare `ownerIds`, and `READ_SCOPE` matches "owned OR shared". Writes keep their owner-only SQL. Every write route first calls a single `refuseReaderWrite` guard, which answers a reader with 403 `read_only`. The client learns its access per project from a tiny `/access` route, and a `useCanEdit()` context hides the edit controls.

**Tech Stack:** Next.js App Router route handlers, Postgres (`pg`), Auth.js v5 GitHub, TanStack Query, sonner toasts, node-script integration tests (`tests/services/*.test.js`, transpiled by hand-maintained loaders).

**Spec:** `docs/superpowers/specs/2026-11-28-project-sharing-read-only-design.md`

## Global Constraints

- Role values: only `'viewer'` (`check (role in ('viewer'))`).
- The share key is `(project_id, provider='github', provider_account_id)`, where `provider_account_id` is GitHub's numeric id as text, the same value as `accounts."providerAccountId"`.
- Token callers always have `githubAccountId: null`, so shares never apply to them.
- A stranger gets a 404, never a 403. A reader writing gets a 403 `{ "error": "read_only" }`.
- Share management is owner-only and session-only. A bearer token gets a 403 `{ "error": "session_required" }`.
- Share cap: `MAX_SHARES_PER_PROJECT = 25`, refused with a 409 `{ "error": "share_limit" }`.
- `sharedBy` is the inviting user's current `users.name`. With no name it falls back to `"another Arkaik user"`. **Never** an email, never `owners.name`.
- The repo-links listing stays owner-only. Repo names already present in the journal or export data are not redacted.
- Copy for the reader toast: `This project is shared with you read-only.`
- Migrations use `if not exists` throughout. The CI idempotency gate re-runs them.
- Before each PR: `npm run lint`, `npx tsc --noEmit`, `npm run generate` with a clean `git status` (CI diffs generated artifacts).
- This ships as a stack of 3 parts (one branch and one PR each) via `gh stack`, using the `gh-stack` skill. Part 3 carries the Lab Note (molecule `arkaik`, all values double-quoted).
- Every new `@/…` import in a transpiled module must be added to **every** loader that transpiles that module (`tests/services/load-*.js`). Fixing one loader does not fix the others. Check them with `grep -l "graph/store" tests/services/load-*.js`.

## Prerequisite — a Postgres to test against

The integration tests need a migrated Postgres, and local Postgres server binaries are gone. **Ask the owner before downloading anything.** The suggested setup is:
`docker run -d --name arkaik-share-pg -e POSTGRES_USER=arkaik -e POSTGRES_PASSWORD=arkaik -e POSTGRES_DB=arkaik_test -p 5433:5432 postgres:16`
then `export DATABASE_URL=postgres://arkaik:arkaik@localhost:5433/arkaik_test && npm run db:migrate`.
If the owner declines, write the tests anyway and rely on the CI `services` job, and say so in the PR.

## Review Focus

1. **A reader publishing someone else's project through Publik.** The Publish action (sidebar and ⌘K) must not exist for a reader. Pinned by the gate test in Task 9.
2. **Typed usernames are messy: `@Alice `, `alice`, `ALICE`.** All of them must resolve to the same share, and a second share is idempotent. Pinned in Task 5.
3. **An invite made before the invitee ever signed in.** The project must appear on their first login. Pinned in Task 3: share first, seed the `accounts` row afterwards.
4. **A reader's conditional GET.** The `If-None-Match` path (`loadValidators`) must answer a reader 304/200 exactly as it answers the owner, not 404. Pinned in Task 3.
5. **A revoked reader holding a persisted cache.** The next refetch returns 404. The project must then leave the list and the cached bundle must be dropped, not stay on screen. Pinned in Task 10.

---

# Part 1 — persistence and read access (branch `sharing/1-read-access`)

### Task 1: Migration and share store

**Files:**
- Create: `db/migrations/014_project_shares.sql`
- Create: `lib/services/graph/shares.ts`
- Modify: `lib/services/limits.ts` (add `MAX_SHARES_PER_PROJECT = 25`)
- Test: `tests/services/graph-shares.test.js` (new), plus a `test:graph-shares` script in `package.json`
- Modify: `.github/workflows/ci.yml`, adding a `services` job step "Project sharing integration tests (read access, read-only writes, share management)" that runs `npm run test:graph-shares`, after `test:graph`.

**Interfaces:**
- Produces, in `shares.ts`:
  - `listShares(projectId: string): Promise<ProjectShare[]>`, where `ProjectShare = { providerAccountId: string; login: string; createdAt: string }`, ordered by `created_at`.
  - `addShare(input: { projectId: string; providerAccountId: string; login: string; invitedBy: number }): Promise<{ ok: true; share: ProjectShare; created: boolean } | { ok: false; reason: "share_limit" }>`. It is idempotent: on conflict it returns the existing row with `created: false`, and the cap is checked only when inserting.
  - `removeShare(projectId: string, providerAccountId: string): Promise<boolean>`.
  - These functions do **no** authorization. Callers must have proven ownership first, which Task 5 does.

The migration is the SQL block in the spec § Data, verbatim.

- [ ] **Step 1: Write the failing test** in `graph-shares.test.js`. Copy the `check`, `seedUser`, `cleanup` and `sessionFor` scaffolding from `graph-api.test.js`, using the email pattern `sharetest-%@example.com`. The cleanup also deletes `accounts` rows for those users. Seed an owner, create a project through `CREATE_PROJECT`, then assert:
  - `addShare` → `created === true`.
  - The same `providerAccountId` again → `created === false`, and `listShares` has length 1.
  - A 26th distinct share → `{ ok: false, reason: "share_limit" }`.
  - `removeShare` → `true`, and a second call → `false`.
  - Deleting the project's row cascades its shares away.
- [ ] **Step 2: Run it and check that it fails.** Run `npm run test:graph-shares`. Expected: it fails because the `project_shares` relation does not exist, or because `shares.js` is not found.
- [ ] **Step 3:** Write the migration, `shares.ts` and the limit. Add `shares.ts` to `load-graph-api.js` (the `write(...)` call plus the `["@/lib/services/graph/shares", "./shares.js"]` rewrite in `COMMON`) and export `shares` from the loader.
- [ ] **Step 4: Run it and check that it passes.** Run `npm run db:migrate && npm run db:migrate && npm run test:graph-shares`. Expected: every line is PASS, and the second migrate is a no-op.
- [ ] **Step 5: Commit** with the message `feat(sharing): project_shares table and share store`.

### Task 2: Caller learns its GitHub account id

**Files:**
- Modify: `lib/services/auth.ts` (`Caller`, `getCaller`)
- Modify: `lib/services/owners.ts` (add the lookup)
- Test: `tests/services/graph-shares.test.js`

**Interfaces:**
- Produces:
  - `Caller.githubAccountId: string | null`.
  - `githubAccountIdFor(userId: number): Promise<string | null>` in `owners.ts`, which runs `select "providerAccountId" from accounts where "userId" = $1 and provider = 'github' limit 1`.
  - A session caller resolves it in parallel with `resolveOwnerIds`. A token caller gets `null` without a query.

- [ ] **Step 1: Write the failing test.** Seed a user with an `accounts` row (`type 'oauth'`, `provider 'github'`, `"providerAccountId" '9000001'`) and set the session to that user. Assert that `(await api.auth.getCaller(new Request(ORIGIN))).githubAccountId === "9000001"`. Then mint a token for the same user and assert that the bearer caller has `githubAccountId === null`. Export `auth` from the loader if it isn't exported already.
- [ ] **Step 2: Run it and check that it fails.** Run `npm run test:graph-shares`. Expected: FAIL, because the value is `undefined`.
- [ ] **Step 3:** Implement as described in Interfaces. Fix any `Caller` literal that `tsc` reports, in `lib`, `app` and the tests.
- [ ] **Step 4: Run it and check that it passes.** Run `npm run test:graph-shares && npm run test:tokens && npx tsc --noEmit`. Expected: all PASS, and tsc reports no errors.
- [ ] **Step 5: Commit** with the message `feat(sharing): callers carry their GitHub account id`.

### Task 3: Reads match "owned or shared"

**Files:**
- Modify: `lib/services/graph/store.ts` (`READ_SCOPE` and every function that uses it, plus `listProjects`, `listProjectAnatomy`, `GraphProjectSummary`)
- Modify: `lib/services/graph/read-route.ts` (the loader signature)
- Modify: every read call site in `app/api/graph/projects/**/route.ts`, `app/api/pollen/**` (if present), `lib/services/github/*.ts` and any `lib` caller that `tsc` names
- Create: `lib/services/graph/access.ts`
- Test: `tests/services/graph-shares.test.js`

**Interfaces:**
- Produces, in `access.ts`:
  - `type ReadAccess = { ownerIds: readonly string[]; githubAccountId: string | null }`.
  - `readAccessOf(caller: Caller): ReadAccess`.
  - `ownerOnly(ownerIds: readonly string[]): ReadAccess`, which returns `{ ownerIds, githubAccountId: null }`. It is for internal callers such as webhooks and the PR planner that act as the owner.
- Store read functions change their second parameter from `ownerIds: readonly string[]` to `access: ReadAccess`. The functions are `loadValidators`, `getNodes`, `getEdges`, `getJournal`, `getJournalStats`, `getJournalPage`, `loadPollenHead`, `pollenEventExists`, `loadPollenSource`, `qualityEventsOfTypes`, `qualityFoldEvents`, `weighingFoldEvents`, `getProject`, `exportProject`, and whatever else interpolates `READ_SCOPE`. Changing the type is the point: a missed call site fails `tsc`.
- `READ_SCOPE` becomes the spec's clause, with `$3` bound to `access.githubAccountId` (null-safe: `= null` never matches). Functions whose statements already use `$3+` renumber their own placeholders.
- Produces `projectAccess(projectId: string, access: ReadAccess): Promise<"owner" | "viewer" | null>`. It is one statement, with no archived filter, the same as `READ_SCOPE`.
- `listProjects(access: ReadAccess)` returns `GraphProjectSummary & { access: "owner" | "viewer"; sharedBy?: string }`. It covers owned and shared projects, non-archived only. `sharedBy` is `coalesce(nullif(inviter.name, ''), 'another Arkaik user')`, taken from `users` joined on `project_shares.invited_by`, and is set only on viewer rows. `listProjectAnatomy(access)` takes the same scope.
- The repo-links functions in `repos.ts` **keep** `ownerIds`. Do not widen them.
- Write functions (`appendJournalEvents`, `updateProjectFields`, `archiveProject`, `applyMutation`, `replaceProjectBundle`, `createProject`) keep `ownerIds`. Do not widen them.

- [ ] **Step 1: Write the failing tests.** Seed an owner O with project P1 and P2, a reader R with a GitHub account `'9000002'` and a share of P1 only, and a stranger S. Set the session to R and assert:
  - `GET_PROJECT(P1)` → 200 with the bundle.
  - `GET_NODES`, `GET_EDGES`, `GET_JOURNAL`, `GET_JOURNAL_PAGE`, `GET_JOURNAL_STATS` and `EXPORT` on P1 → 200.
  - `GET_PROJECT(P2)` → 404. This is the anti-goal: one share never exposes a sibling project.
  - `GET_PROJECT(P1)` with `If-None-Match` set to the previous ETag → 304 (Review Focus 4).
  - `LIST_PROJECTS` → contains P1 with `access: "viewer"` and `sharedBy: "sharetest owner"`. It does not contain P2.
  - With O's session, the listing shows P1 and P2 as `access: "owner"`, with no `sharedBy`.
  - With S's session, `GET_PROJECT(P1)` → 404.
  - With a token minted by R → `GET_PROJECT(P1)` → 404.
  - **Invite before sign-in** (Review Focus 3): share P2 with id `'9000003'` while no account exists, then seed user U with an account `'9000003'`. With U's session, `GET_PROJECT(P2)` → 200.
  - With O's inviting user renamed to `''`, R's listing shows `sharedBy: "another Arkaik user"`.
- [ ] **Step 2: Run it and check that it fails.** Run `npm run test:graph-shares`. Expected: the reader assertions FAIL with 404.
- [ ] **Step 3:** Implement as described in Interfaces. Routes pass `readAccessOf(caller)`. Internal owner-acting callers pass `ownerOnly(...)`.
- [ ] **Step 4: Run it and check that it passes.** Run `npm run test:graph-shares && npm run test:graph && npm run test:graph-etag && npm run test:pollen-feed && npm run test:github && npx tsc --noEmit && npm run lint`. Expected: all PASS and clean. The existing suites prove the owner-only behaviour is unchanged.
- [ ] **Step 5: Commit** with the message `feat(sharing): reads match owned or shared projects`. Then open the part-1 PR with `gh stack`. It carries no Lab Note and needs the `no-lab-note` label if the reminder asks for one.

---

# Part 2 — API (branch `sharing/2-api`, stacked on part 1)

### Task 4: Readers' writes are refused with 403

**Files:**
- Create: `lib/services/graph/write-guard.ts`
- Modify: every write handler under `app/api/graph/projects/[projectId]/` — `route.ts` PATCH and DELETE, `mutations` POST, `bundle` PUT, `journal` POST, `quality/events` POST, `live` POST, `screenshots` POST, `weighing/events` POST, and `repos` GET, POST and DELETE
- Test: `tests/services/graph-shares.test.js`
- Modify: `tests/services/load-graph-api.js` (add the guard module and the repos route, and export `GET_REPOS`, `LINK_REPO` and `UNLINK_REPO`)

**Interfaces:**
- Consumes: `projectAccess` and `readAccessOf` from Task 3.
- Produces: `refuseReaderWrite(caller: Caller, projectId: string): Promise<Response | null>`. It returns `Response.json({ error: "read_only", message: "This project is shared with you read-only." }, { status: 403 })` when the access is `"viewer"`, and `null` otherwise. It skips the query when `caller.githubAccountId === null`. Each route calls it right after its scope check and before any read or body parse.

- [ ] **Step 1: Write the failing tests.** With R's session on P1, call each write handler with a body that would succeed for the owner (reuse the fixtures from `graph-api.test.js`) and assert:
  - Status 403 and `error === "read_only"`.
  - P1's `version` and the `graph_events` count are unchanged after **all** of the calls.
  - With O's session, one mutation still returns 200.

  Then add a **source gate**: for every `app/api/graph/projects/**/route.ts` that exports `POST`, `PUT`, `PATCH` or `DELETE`, each of those handler bodies contains `refuseReaderWrite(`. Use the TypeScript AST, so a new write route without the guard fails. Allowlist only `app/api/graph/projects/route.ts` POST (create has no project) and the shares route from Task 5, which has its own owner check.
- [ ] **Step 2: Run it and check that it fails.** Run `npm run test:graph-shares`. Expected: FAIL, because the writes return 404 and the source gate lists the routes missing the guard.
- [ ] **Step 3:** Implement the guard and add the call to each handler.
- [ ] **Step 4: Run it and check that it passes.** Run `npm run test:graph-shares && npm run test:graph && npm run test:quality-events && npm run test:live && npm run test:screenshot-door && npx tsc --noEmit`. Expected: all PASS.
- [ ] **Step 5: Commit** with the message `feat(sharing): readers' writes are refused read-only`.

### Task 5: Share management API and GitHub username lookup

**Files:**
- Create: `lib/services/github/users.ts`
- Create: `app/api/graph/projects/[projectId]/shares/route.ts`
- Create: `app/api/graph/projects/[projectId]/access/route.ts`
- Modify: `tests/services/load-graph-api.js` (both routes and `users.ts`)
- Test: `tests/services/graph-shares.test.js`

**Interfaces:**
- Produces `normalizeGithubLogin(raw: string): string | null`. It trims, strips one leading `@`, and returns `null` unless the result matches `/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/`.
- Produces `lookupGithubUser(login: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: true; id: string; login: string } | { ok: false; reason: "not_found" | "unavailable" }>`. It sends `GET https://api.github.com/users/{login}` with the headers `Accept: application/vnd.github+json` and `User-Agent: arkaik`. If `GITHUB_TOKEN` is set, it adds a bearer header. A 404 maps to `not_found`. Any other non-2xx, or a network error, maps to `unavailable`. `id` is `String(json.id)`, and `login` is `json.login` (GitHub's casing).
- The shares route is session only: a token caller gets 403 `session_required`. Access is `projectAccess(projectId, readAccessOf(caller))`: `null` → 404, `"viewer"` → 403 `read_only`, `"owner"` → proceed.
  - `GET` → `{ shares: ProjectShare[] }`.
  - `POST { login }`:
    - A bad login → 400 `invalid_login`.
    - Lookup `not_found` → 404 `unknown_github_user`.
    - `unavailable` → 502 `github_unavailable`.
    - `id === caller.githubAccountId` → 400 `cannot_share_with_self`.
    - Otherwise `addShare` → 201, or 200 when `created === false`, with body `{ share }`.
    - `share_limit` → 409.
  - `DELETE ?account=<providerAccountId>` → 204, or 404 `not_found` when no such share exists.
- The access route: `GET` → `{ access: "owner" | "viewer", sharedBy?: string }`, using the same `sharedBy` rule as `listProjects`, or 404. It needs the `graph:read` scope.

- [ ] **Step 1: Write the failing tests.** Stub `globalThis.fetch` with a map of `login → {id, login}` that returns 404 for unknown logins and throws for `"boom"`. Assert:
  - `POST {login: "@ShareReader "}` → 201.
  - `POST {login: "sharereader"}` → 200, and `GET` lists one share (Review Focus 2).
  - Unknown → 404 `unknown_github_user`; `"boom"` → 502; `"bad login!"` → 400 `invalid_login`; the owner's own login → 400 `cannot_share_with_self`.
  - The reader calling `GET`, `POST` or `DELETE` → 403 `read_only`; the stranger → 404; a token of the owner → 403 `session_required`.
  - `DELETE` → 204, after which the reader's `GET_PROJECT(P1)` → 404 (revocation is immediate).
  - The access route → owner `{access:"owner"}`, reader `{access:"viewer", sharedBy:"sharetest owner"}`, stranger 404.
- [ ] **Step 2: Run it and check that it fails.** Run `npm run test:graph-shares`. Expected: FAIL, because the modules are not found.
- [ ] **Step 3:** Implement as described in Interfaces.
- [ ] **Step 4: Run it and check that it passes.** Run `npm run test:graph-shares && npx tsc --noEmit && npm run lint`. Expected: all PASS.
- [ ] **Step 5: Commit** with the message `feat(sharing): share by GitHub username, revoke, and an access route`.

### Task 6: Docs

**Files:**
- Modify: `docs/spec/services.md` § Hosted Graph Projects → Tenancy. Reads are owner-scoped **or** share-matched, writes are owner-only, a reader gets 403 `read_only`, tokens never match shares, and the shares and access routes with their status codes are listed.
- Modify: `docs/hosted-projects.md`. Add a "Share a project (read-only)" step.

- [ ] **Step 1:** Write both sections.
- [ ] **Step 2:** Run `npm run lint`. Expected: clean.
- [ ] **Step 3: Commit** with the message `docs(sharing): tenancy covers read-only shares`. Then open the part-2 PR (no Lab Note).

---

# Part 3 — UI (branch `sharing/3-ui`, stacked on part 2)

### Task 7: The client knows its access

**Files:**
- Modify: `lib/data/data-provider.ts` (`ProjectSummary`, `DataProvider`)
- Modify: `lib/data/remote-provider.ts`, `local-provider.ts`, `seed-provider.ts`, `routing-provider.ts`
- Modify: `lib/data/project-queries.ts` (add the key and query options)
- Create: `lib/hooks/useProjectAccess.tsx`
- Modify: `app/project/[id]/layout.tsx` (wrap the chrome in the provider)
- Test: `tests/data/project-access.test.js` (new, with a `test:project-access` script and a CI `build` job step next to the other `tests/data` steps)

**Interfaces:**
- Produces:
  - `type ProjectAccessInfo = { access: "owner" | "viewer"; sharedBy?: string }`.
  - `ProjectSummary.access?: "owner" | "viewer"` and `ProjectSummary.sharedBy?: string`, mapped from the listing by `remote-provider.listProjects`.
  - `DataProvider.getProjectAccess(id: string): Promise<ProjectAccessInfo | undefined>`. The local and seed providers return `{ access: "owner" }`. The remote provider calls `GET /projects/:id/access` and returns `undefined` on a 404.
  - `projectAccessKey(id)` and `projectAccessQueryOptions(id)`.
  - `ProjectAccessProvider({ projectId, children })`, `useProjectAccess(): ProjectAccessInfo & { loading: boolean }` and `useCanEdit(): boolean`. For a hosted id the hook returns `false` while loading (fail closed), and it always returns `true` for local and seed ids.

- [ ] **Step 1: Write the failing test.** Follow the pattern of the existing `tests/data/*` loaders. Assert:
  - With a stub `fetch`, the remote provider's `getProjectAccess` maps `{access:"viewer", sharedBy:"X"}` and returns `undefined` on a 404.
  - `listProjects` carries `access` and `sharedBy` through.
  - The local and seed providers return `owner`.
- [ ] **Step 2: Run it and check that it fails.** Run `npm run test:project-access`. Expected: FAIL.
- [ ] **Step 3:** Implement as described in Interfaces.
- [ ] **Step 4: Run it and check that it passes.** Run `npm run test:project-access && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** with the message `feat(sharing): the client knows whether it can edit a project`.

### Task 8: The owner's Share panel

**Files:**
- Create: `lib/data/shares-client.ts`, exporting `listShares(projectId)`, `addShare(projectId, login)` and `removeShare(projectId, providerAccountId)`. These fetch the Task 5 route and throw a `RemoteProviderError`-like error that carries `status` and `body.error`.
- Create: `components/settings/SharePanel.tsx`
- Modify: `app/project/[id]/settings/page.tsx`, rendering `SharePanel` only when `isHostedProjectId(id) && access === "owner"`. While the access is not `owner`, also hide `RepoLinksPanel`, the archive/delete controls and `ProductManagerPanel` editing.

What the panel does:
- A username field and a "Share" button. A list of people with access, each showing the `https://github.com/<login>.png?size=40` avatar, the login and the date, with a "Remove" button.
- Below the list, a line: `People you share with can browse everything in this project, but can't change anything.`
- Error copy per `error` code, written in the tone of the surrounding settings panels:
  - `unknown_github_user` → no GitHub user by that name.
  - `cannot_share_with_self`
  - `share_limit`
  - `github_unavailable` → try again.
  - `invalid_login`

Follow `RepoLinksPanel`'s structure and styling (it is the nearest sibling: a hosted-only list with add and remove).

- [ ] **Step 1:** Build the panel and wire it in.
- [ ] **Step 2: Verify visually** following the memory recipe: playwright in the scratchpad against `npm run dev`. Use a hosted project if the local DB from the Prerequisite is available. Otherwise stub the route responses with playwright `page.route`. Screenshot the empty panel, the panel with 2 shares, and the unknown-user error. Expected: it matches the description above, in both looks (Expressive and Calm).
- [ ] **Step 3:** Run `npx tsc --noEmit && npm run lint`. Expected: clean.
- [ ] **Step 4: Commit** with the message `feat(sharing): share a project from its settings`.

### Task 9: Reader mode across surfaces

**Files:**
- Modify: the projects listing (`components/projects/ProjectCard.tsx` and whatever renders card actions). For `access === "viewer"`, show a chip `Shared by {sharedBy} · read-only` and no archive or rename actions.
- Modify: `components/layout/ProjectSidebar.tsx`. A quiet `Read-only` marker next to the project name for viewers, and the **Publish** item hidden.
- Modify: `app/project/[id]/layout.tsx`. ⌘K create and publish commands are dropped for viewers (filter `buildProjectCommands` / `buildNodeCommands` output by `canEdit`), and so are edit node commands.
- Modify: every component that takes a write function from `useNodes`, `useEdges`, `useWeighing`, `useDuplicateNode`, `useAcceptanceIntake`, `useProject` (`saveProject`), the canvas draft hooks, or the provider directly. Each one reads `useCanEdit()` and, when it is false, passes no edit callbacks or `readOnly` (for example `Canvas readOnly`, `NodeDetailPanel` without `onUpdate`, `WeighingGroup readOnly`, `StatusTrack` without `onChange`). To list them, run `grep -rlE "addNode|removeNode|removeNodes|updateNode|applyMutations|addEdge|removeEdge|updateEdge|saveProject|duplicateNode" components app`.
- Test: `tests/app/read-only-gates.test.js` (new, with a `test:read-only-gates` script and a CI `build` step)

**Interfaces:**
- Consumes `useCanEdit()` from Task 7.

- [ ] **Step 1: Write the failing source gate.** Use the TypeScript AST (see the memory on source-asserting suites: `forEachChild` stops on a truthy return). It asserts that every `.tsx` under `components` and `app` that references one of the write names in the grep above, or `PublishDialog`/`setPublishOpen`, also references `useCanEdit`, unless it is in an explicit allowlist that gives a one-line reason per file. The allowlist is for files whose callers already gate them, such as a leaf component that only receives callbacks. Also assert that `ProjectSidebar.tsx` references `useCanEdit`.
- [ ] **Step 2: Run it and check that it fails.** Run `npm run test:read-only-gates`. Expected: FAIL, listing the ungated files.
- [ ] **Step 3:** Gate each file until the test passes. Prefer gating where the callbacks are created over gating every leaf.
- [ ] **Step 4: Verify visually.** Open a project as a reader, either with a real share in the local DB or with `/access` stubbed to `viewer`. Screenshot the map canvas, a node panel, acceptances, decisions, settings and the ⌘K palette. Expected: no create, edit, drag or publish affordance anywhere, export still offered, and the read-only marker visible. Then switch to the owner and confirm every control is back.
- [ ] **Step 5:** Run `npm run test:read-only-gates && npx tsc --noEmit && npm run lint`, then every `test:*` script whose test file reads component source (find them with `grep -l "readFileSync" tests/app/*.test.js`; they include product-scope, panel-semantics and platform-variants-gates). Expected: all green. These suites fail on moved JSX, so a failure there is a shape violation to fix, not a flake.
- [ ] **Step 6: Commit** with the message `feat(sharing): readers browse without edit controls`.

### Task 10: The 403 toast and revocation cleanup

**Files:**
- Modify: `lib/data/remote-provider.ts`, in `request()`. On a 403 whose body has `error === "read_only"`, call `toast("This project is shared with you read-only.")` (sonner), then throw as today.
- Modify: `lib/hooks/useProject.ts`, or the bundle query in `project-queries.ts`. When a hosted project's fetch resolves `undefined` (a 404) after it was once loaded, remove its bundle, journal and access queries from the cache and `invalidateProjects()`. The project then leaves the list and the persisted copy goes.
- Test: `tests/data/project-access.test.js` (its loader stubs `sonner` with a recording `toast`, the same way the graph loader stubs `@/auth`)

- [ ] **Step 1: Write the failing tests.**
  - With a stub `fetch` that returns 403 `read_only` on a mutation, a stubbed `toast` is called once with the exact copy, and the error still rejects.
  - With a query client seeded with a cached bundle for `prj_x` and a stub returning 404, after the refetch `client.getQueryData(bundleKey("prj_x"))` is `undefined` and the projects key is invalidated (Review Focus 5).
- [ ] **Step 2: Run it and check that it fails.** Run `npm run test:project-access`. Expected: FAIL.
- [ ] **Step 3:** Implement both behaviours.
- [ ] **Step 4: Run it and check that it passes.** Run `npm run test:project-access && npx tsc --noEmit && npm run lint && npm run generate && git status --short`. Expected: PASS, clean, and no generated diff.
- [ ] **Step 5: Commit** with the message `feat(sharing): a friendly read-only refusal, and revoked projects leave`. Then open the part-3 PR with this Lab Note:

```yaml
en:
  title: "Share a project with a friend, read-only"
  summary: "Type someone's GitHub username in your project's settings and they can explore your whole map, without being able to change a thing. Remove them whenever you like."
fr:
  title: "Partage un projet en lecture seule"
  summary: "Ajoute le pseudo GitHub de quelqu'un dans les réglages du projet : il pourra parcourir toute ta carte, sans rien pouvoir modifier. Tu retires l'accès quand tu veux."
suggested:
  molecule: arkaik
  type: feature
  tags: [sharing]
```

After opening each PR, read its comments, because the Lab Note reminder may comment.
