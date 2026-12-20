---
title: "Spec: Journal & Events"
navTitle: "Journal & Events"
order: 2
icon: notebook
---

# Journal & Events

> Status: **Implemented** (Format Level 2, see [bundle-format.md](bundle-format.md)) — the event vocabulary, JSONL sidecar IO, cross-checks, and projections live in `packages/schema/src/journal*.ts` and `projections.ts`; the app dual-writes via `lib/data/emit-events.ts`, and the CLI reads/writes the sidecar (`arkaik log`, `arkaik release`). This document remains the normative contract.
> The key words MUST, MUST NOT, SHOULD, and MAY are to be interpreted as in RFC 2119.

## Purpose

The journal turns status from a mutable field that forgets into a tracked evolution. It is an **append-only log of typed events** recording how the product graph changed: status transitions, releases, ideas, requests, reference updates. From it, consumers derive the features a static snapshot cannot offer — per-node timelines, changelogs, release notes, and a backlog of ideas and requests.

## Storage Shapes

### Canonical (repo): JSONL sidecar

In a repository (Kommit mode), the journal is a sidecar file next to the snapshot — never inside it. The snapshot stays small and the history cannot corrupt it.

```
docs/arkaik/
  bundle.json                     # snapshot (Levels 0–2)
  journal.jsonl                   # append-only, one event per line
  journal/
    archive-1.3.0.jsonl           # compacted history per release (optional)
  assets/                         # repo-hosted asset files
```

`arkaik init` configures `.gitattributes`:

```
docs/arkaik/journal.jsonl merge=union
```

JSONL is the one shape where git's union merge is sound: one line = one self-contained event, concurrent appends merge automatically, and order is recoverable from the events themselves. A malformed line invalidates exactly one event — the validator reports the line number — and can never damage existing history or the snapshot. This is the property that makes agent writes safe: appending is structurally incapable of the corrupt-the-whole-JSON failure that whole-file regeneration invites.

### Interchange: embedded `journal[]`

When a single file is needed (drag-in import to the app, Publik, LLM output), `arkaik pack` embeds the journal as the bundle's optional `journal` array. This is a *projection for transport*, not a storage recommendation. Publik publishes without the journal by default — history stays private unless explicitly included.

## Event Envelope

One event is one JSON object:

```ts
interface JournalEvent {
  id: string;      // ULID — sortable, collision-free without coordination
  ts: string;      // ISO 8601 timestamp
  actor?: string;  // who/what wrote it: "alexis", "claude-code", "arkaik-sync", "arkaik-ci", "arkaik-cli", "arkaik-app", "arkaik-mcp"
  type: string;    // vocabulary below
  // ...type-specific payload fields, flat on the object
}
```

| Rule | Detail |
|---|---|
| Ordering | Consumers MUST order events by `ts`, tiebreaking by `id`. Files MAY contain out-of-order lines (union merge reorders); consumers MUST tolerate this |
| Forward compatibility | Unknown `type` values and unknown fields MUST be preserved on rewrite and ignored on read. The vocabulary grows without version bumps; a per-event `v` field is reserved for the day an existing payload shape must change |
| Payload discipline | Events MUST NOT embed asset payloads (screenshots, images). `node.updated` records changed field *paths* (and old/new values only for short scalar fields like `title`), never blob contents |
| Project scope | Events carry no `project_id`; scope is implied by the file they live in / the bundle that embeds them |

## Event Vocabulary (v1)

| Type | Payload | Meaning |
|---|---|---|
| `node.created` | `node_id`, `species`, `title` | Node added to the graph |
| `node.updated` | `node_id`, `fields[]`, optional `from`/`to` for scalars | Non-status fields changed |
| `node.status_changed` | `node_id`, `from`, `to`, `platform?`, `detail?` | Lifecycle transition; `platform` present when a per-platform view status moved. `detail` is free-form evidence for the move — a deployment URL, a store build number — written by the hosted `release:append` door (issue #424) and absent on edits through the mutations route. Historical events MAY carry the pre-v3 ids `prioritized`/`blocked` in `from`/`to`; validators MUST accept them — history is never rewritten |
| `decision.status_changed` | `node_id`, `from`, `to` | A decision moved between decision states (`metadata.decision_status`); `from`/`to` are decision-status ids, not lifecycle ids |
| `node.deleted` | `node_id` | Node removed. **Implies** cascade removal of every edge referencing it — writers do not emit the cascaded `edge.removed` events, and consumers/validators MUST apply the cascade |
| `edge.added` | `edge_id`, `source_id`, `target_id`, `edge_type` | Relationship created |
| `edge.removed` | `edge_id` | Relationship removed (non-cascade) |
| `release.tagged` | `version`, `notes?`, `platform?` | A version shipped. `platform` optional: absent = project-wide; present = that platform's release rhythm |
| `deliverable.shipped` | `deliverable_id`, `title`, `summary?`, `url?`, `node_ids?`, `platform?`, `lab_note?` | A unit of shipped work (typically one merged PR): entity changes + a summary note. Re-appending with the same `deliverable_id` **edits** — consumers resolve content latest-wins, anchored at the first occurrence |
| `idea.proposed` | `title`, `description?`, `node_id?` | An idea, before (or linked to) any node |
| `request.filed` | `title`, `description?`, `source?`, `node_id?`, `source_kind?`, `verbatim?`, `provenance?`, `stake_ids?`, `finding_id?`, `criterion_id?`, `url?` | A **signal**: something that arrived from outside the graph (user feedback, a ticket, an interview line, a form answer, an audit finding, an idea, a benchmark). Only `title` is required. See [Signals](#signals) |
| `ref.added` | `node_id`, `ref_id`, `ref_type`, `url` | External reference attached |
| `ref.removed` | `node_id`, `ref_id` | External reference detached |
| `ref.status_changed` | `node_id`, `ref_id`, `from?`, `to`, `synced_at` | Mirrored external status moved (issue closed, PR merged) |
| `screenshot.recorded` | `node_id`, `platform`, `format?`, `source` (`ci` \| `manual`), `form` (`url` \| `path` \| `data`), `url?`, `commit?`, `order?`, `detail?` | A screenshot of this node on this platform exists (spec 2026-11-01). `url` is present for the `url` and `path` forms and absent for `data` — events never embed asset payloads, so a data-URI shot is recorded as "a manual shot was taken" and the bytes live in the snapshot only. `commit` is the sha the shot was taken from and `order` its height on the default branch, both CI only. `format` is one of the `web` screen formats (`mobile`, `desktop`); absent means the plain platform slot, and the slot is then the pair `platform` + `format`. The current slot is the projection: `metadata.platformScreenshots[platform]` plus `metadata.platformScreenshotMeta[platform]`, or for a format `metadata.webFormatScreenshots[format]` plus `metadata.webFormatScreenshotMeta[format]` ([bundle-format.md](bundle-format.md) § Asset Values), written only by the `record_screenshot` op, whose ingest rule (a manual shot always lands; a CI shot lands only at or above the slot's `ci_order` watermark; the latest accepted by `(ts, id)` is current) is decided once in `@arkaik/schema`'s `decideScreenshot` |
| `screenshot.removed` | `node_id`, `platform`, `format?` | The slot was cleared on purpose. The `ci_order` watermark survives, so a late CI re-run cannot resurrect the shot. `format` names the slot as on `screenshot.recorded` |
| `journal.baseline` | `node_ids[]` | This journal's coverage begins here: the listed nodes already existed and their creation is **not** recorded in it. A writer emits exactly one, immediately before its first append to a journal that does not cover the whole snapshot (a bundle exported from the app, hand-authored, or pre-journal). It is a statement about coverage, never fabricated history — the alternative, backfilling a `node.created` per node, would invent events nobody witnessed |
| `quality.audit.completed` | `audit_id`, `framework_version`, `commit?`, `scores?`, `counts?`, `scope?`, `baseline?` | A Kritik audit run landed. `scores[surface][domain]` is a 0-100 domain score; `counts` tallies open findings by severity. The full evidence stays in the bundle's `quality` section — the event carries what a feed can summarize. `scope` (`{partial?, cells?, since?}`, issue #443) marks a scoped re-audit: only the cells a batch of fixes made stale were re-scored, measured from the audit named in `since`. `baseline` (issue #472) marks a restored audit's reading rebuilt from its stored assessments rather than recorded by `--record` — synthesized on read as a hosted project's implicit first row, dated where the audit was taken and capped before the first finding decision, and written for real, backdated to that same `ts`, by the first hosted score (issue #473). A hosted scoped re-audit's completion is posted as `scope: true` + `audit_id` + `commit?` and the server computes its `scores`, `counts` and `scope` |
| `quality.assessment.scored` | `audit_id`, `criterion_id`, `surface`, `level`, `evidence`, `commit?`, `scope? ({since?})` | One `(criterion × surface)` score, written by a hosted session with no `scores.json` to accumulate into (issue #473). The read folds these latest-wins per cell over the bundle's `quality` section, the way a repo checkout folds a re-score in place. `scope.since` names the recorded audit the scoped re-audit was measured from. Hosted scoring is scoped-only: the server refuses a cell the scope does not list and names the audit (`<YYYY-MM>-scoped`, continuing an open one) |
| `quality.finding.opened` | `finding_id`, `criterion_id`, `surface`, `severity`, `priority`, `title`, `node_ids?`, `issue_url?` | A quality finding was retained after the adversarial verification pass. `node_ids` ties it to the graph exactly as `deliverable.shipped` does |
| `quality.finding.resolved` | `finding_id`, `resolved_by?`, `node_ids?` | The fix merged; `resolved_by` is the PR or commit URL that closed it |
| `quality.finding.accepted` | `finding_id`, `reason`, `node_ids?` | The risk was accepted as known and owned, recorded away from a checkout (issue #400) — in a repo, acceptance is written into the findings file instead and no event is emitted. The read derives `accepted-risk` from it |
| `quality.signal.tripped` | `criterion_id`, `surface`, `signal`, `commit?`, `detail?` | A criterion's mechanical monitoring check failed between two audits |
| `weighing.assessment.recorded` | `matrix`, `subject`, `criterion`, `level`, `scorer`, `confidence`, `evidence?`, `refs?`, `basis?`, `run?`, `p_serves?`, `p_costs?` (0..1) | One assessment (an `WeighingAssessment` minus its `ts`, which is the envelope's) written away from a checkout — a hosted session or a browser project (docs/rfcs/weighing.md). The read folds these latest-wins per `(matrix, subject, criterion, scorer.kind)` over the bundle's `weighing` section — latest by `ts` (an event replaces a stored row only when it is at least as recent; a `rule`-scored event is skipped), the way a repo checkout folds a sidecar re-score in place. The writer stamps `scorer` (a session is `human`, a token `agent` and also carries `scorer.on_behalf_of`, the token owner's opaque user id, never an email) and `basis` (the set's version and the subject's fingerprint); a caller cannot supply them. In a repository no event is written — `docs/weighing/` is the record |
| `weighing.set.saved` | `set` | A criteria set saved whole — latest wins by `set.id`. Slice 1 admits exactly one: the `positioning` (`role: "positioning"`, `extends: "value-contribution@2"`, `status: "draft" \| "active"`) |

The six `quality.*` types are Kritik's (docs/rfcs/kritik.md § 3.2). They follow the same rule as every other event — facts, not state: current quality is a projection (`deriveQualityMatrix`), the latest audit plus opened-minus-resolved-or-accepted findings, with any hosted `quality.assessment.scored` events folded over the audit's cells latest-wins. Writers SHOULD set `actor` on them so human, agent, and CI scores stay tellable apart; `validateBundle` warns when one does not, and never blocks. A trip written from CI against a hosted project carries the `commit` it observed and, by convention, its run URL in `detail` — the one writer that always knows both, and pays nothing to say so (issue #406).

The two `weighing.*` types follow the same rule — facts, not state: the weighing section a reader sees is a projection, the stored section with these events folded over it. Like `quality.assessment.scored` they are in the strict schema map (`JOURNAL_EVENT_SCHEMAS`) but not in the 22-type `JOURNAL_EVENT_TYPES` list, and `validateBundle` warns when one has no `actor`.

## Signals

`request.filed` is the one event for every signal ([rfcs/stake-architecture.md § 5](../rfcs/stake-architecture.md)). It was generalised **additively**: no new event type, no `v` bump, every `request.filed` written before stays valid, and every reader that already knew it keeps working. Only `title` is required.

| Field | Meaning |
|---|---|
| `source` | The source's own name, a **free string** (`"user"`, `"beta-feedback"`). Never retyped |
| `source_kind` | What sort of source: `ticket`, `interview`, `form`, `feedback`, `audit-finding`, `idea`, `benchmark` or `other`. Absent on a legacy request |
| `verbatim` | The input exactly as voiced, never edited |
| `provenance` | `observed` or `anticipated`. Absent reads as `observed` |
| `stake_ids` | Stakes already known at filing time. Optional: most signals are filed before any stake exists |
| `finding_id`, `criterion_id` | `source_kind: "audit-finding"`: the Kritik finding and its criterion. A finding id (`F-2026-08-SEC-web-01`) reads like a flow id, so it never goes in `node_id` or `stake_ids` |
| `url` | An external reference for the source item |

**The signal ↔ stake link runs both ways.** The durable side is the stake's `metadata.evidence[]` (`{ event_id?, quote?, voice?, date? }`, written when a signal is qualified into a stake, see [bundle-format.md § Stake Nodes](bundle-format.md#stake-nodes)); the optional side is `stake_ids[]` on the event. Readers treat either as the link:

- **Backlog**: a signal is closed when its `node_id` exists, **or** any of its `stake_ids` exists, **or** an existing stake's `evidence[].event_id` cites it. Evidence closes by event id, whatever the item's type, so an `idea.proposed` a stake cites is closed too (an idea is the same kind of input, qualified into a stake the same way); `stake_ids` is read on `request.filed` only.
- **Node timeline**: a stake's timeline lists the signals linked either way.
- **Cross-check**: a `stake_ids` entry naming a node that never existed is a **warning** (`journal-dangling-stake-ref`), never an error, because a stake can be deleted legitimately and history is not rewritten.
- **Cross-check**: an option's `metadata.suggested_by` naming a journal event that is absent from a non-empty journal is a **warning** (`option-suggested-by-dangling`), never an error. A missing or empty journal is not checked.
- A `benchmark` signal is a signal like any other; it simply never counts toward frequency or mattering.
- Signals are not projected to the pollen feed.

## Authority & Consistency Model

The journal is **not** event sourcing, and v1 makes no replay promises. The rules:

1. **The snapshot is authoritative for current state. The journal is authoritative for history.**
2. Writers (the skill, the CLI, later the app) **dual-write**: patch the snapshot *and* append the matching event in the same change.
3. The validator cross-checks the two **by value, never by timestamp** (per-node timestamps don't exist and clocks lie): the last `node.status_changed.to` for a node must equal its current `status`; every node has a `node.created` **or is named by a `journal.baseline`**; no event references a node or edge that never existed (a baselined id counts as having existed). The baseline is what makes adoption possible: a journal that starts life after the graph does would otherwise be flagged for every pre-existing node the moment its first event lands, so a writer MUST emit one covering the uncovered nodes before its first append, and MUST NOT backfill `node.created` events instead. Any mismatch is a validation error naming both sides. The same rule extends to decisions: the last `decision.status_changed.to` for a node must equal its current `metadata.decision_status` (absent reads as `proposed`). A node with at least one `decision.status_changed` event but no longer present in the snapshot (legitimately deleted after its last transition) is not cross-checked. Screenshots are cross-checked as a **warning**, not an error: for a slot with at least one `screenshot.*` event, `platformScreenshots[platform]` must equal the last `screenshot.recorded.url` (be non-empty for a `data` form, be empty after a `screenshot.removed`). A slot with no event is the legacy `update_node` path and is not diagnosed. A slot is a platform, or one format of `web`, and each is judged on its own: a `mobile` event never answers for the plain `web` slot, nor the reverse, and a format slot is compared with `webFormatScreenshots[format]`. An event that names no slot belongs to none: one whose `format` is unknown, one whose `format` sits on a platform other than `web`, and one whose `platform` is no known platform. Every reducer skips it and the cross-check stays silent about it, so a writer newer than the reader costs nothing worse than an event the reader cannot place.
4. Divergence is repaired **explicitly**: `arkaik doctor` appends corrective events to make history consistent with the snapshot (the snapshot wins). Consumers MUST NOT silently re-project the snapshot from the journal — that would launder drift instead of surfacing it.

## Releases, Compaction & Growth

- `release.tagged` events are the version markers. The changelog between two versions is the ordered slice of events between their markers; a release note is that slice summarized (by template or by an agent), filtered to the platforms of the affected nodes when `platform` is used.
- **Deliverables** sit between events and releases: a `deliverable.shipped`
  records a unit of shipped work (typically one merged PR) with a summary
  note, a `url`, and the touched `node_ids`. A deliverable belongs to release
  `V` when its **first** occurrence falls inside `V`'s changelog slice; the
  first occurrence anchors *when it shipped*, and later re-appends with the
  same `deliverable_id` edit content (latest occurrence wins) without moving
  it between releases. A first occurrence after the last marker is
  *unreleased*. There is no `deliverables[]` list on `release.tagged` — the
  slice is the grouping. A deliverable born from a merged PR's Lab Note
  carries the full note under `lab_note` (`en` required, `fr`/`suggested`/
  `nodes` optional) — the bilingual half exists so downstream projections (the
  pollen feed) keep both languages. A note's `nodes` are the ids the author
  declared; they are checked against the snapshot and unioned with the
  acceptances the pull request mentions to form `node_ids`, so the event's own
  list never names a node the graph does not hold.
- `arkaik release` tags the version, generates the release-note draft, and MAY **compact**: move the released slice from `journal.jsonl` to `journal/archive-{version}.jsonl`. Archives are part of history (projections may read them); the working journal stays small. Compaction differs from the changesets tool's model deliberately — changeset files are *consumed* at release, journal history is *kept*.
- Because compaction relocates history rather than dropping it, **validators MUST fold `journal/archive-*.jsonl` in alongside `journal.jsonl`** when a bundle carries no embedded journal: the archives are the journal. Reading only the working file makes an ordinary release look like data loss — the first release archives every `node.created`, and any later one can archive a node's newest transition and strand an older one as the apparent "last" — so the cross-check would fail a perfectly healthy project. A malformed archive line is the same hard error as a malformed sidecar line, reported with its file and line number. An embedded `journal` array still wins outright; the packed interchange form carries its own history.
- The hosted app stores journals under a separate storage key from the snapshot store, so history growth never inflates every snapshot write. App-side event *emission* is gated on the IndexedDB migration for the same reason (see the roadmap in [vision.md](../vision.md)).

## Projections

Projections are pure functions over (snapshot, journal) — the same pattern as the existing status rollups in `lib/utils/platform-status.ts`. Planned module: `lib/utils/journal.ts`.

| Projection | Answers | Surface |
|---|---|---|
| Node timeline | "How did this view get to `live` on iOS?" | History section in the node detail panel |
| Changelog | "What changed between 1.2 and 1.3?" | Project-level journal/changelog view |
| Deliverables | "What units of work shipped, and in which release?" | Changelog page — one section per milestone, deliverables as its timeline; `arkaik release` draft grouping |
| Commitments | "What moved from idea to committed work?" | Design page (backlog → commitments → decisions) |
| Release notes | "What do we tell users shipped?" | Generated draft at `arkaik release` |
| Backlog | "Which ideas and requests are open?" | Ideas/requests list (an `idea.proposed` is *open* until a linked node exists or a resolving event closes it; a `request.filed` is also closed once a stake it names exists, and either kind is closed once a stake cites it as evidence, see [Signals](#signals)) |
| Stake proof | "Where does this stake stand, and on which platforms?" | `deriveStakeProof` (`packages/schema/src/stake-proof.ts`): the state and the verified and delivered halves, in the stake editor and the MCP tool `stake_proof`. It reads only `PROOF_EVENT_TYPES` (below) |

A bundle without a journal simply renders none of these — the empty state, not an error. That is the whole backward-compatibility story.

**`PROOF_EVENT_TYPES`.** The stake proof reads a stable list of seven event types, exported by `@arkaik/schema` so every consumer asks one query (the app projects its journal read to it, so a hosted project sends nothing else for this): `node.created` (the date a stake was raised), `node.status_changed` (the latest move of an acceptance into `releasing` or `live`, per platform, is the check a verification rests on), `decision.status_changed`, `quality.finding.opened`, `quality.finding.resolved`, `quality.finding.accepted` and `quality.assessment.scored` (a requirement's findings and scores). The two `quality.finding.*` closing events carry no criterion, so a reader joins them to their `opened` event by `finding_id`. `deliverable.shipped` is deliberately not on the list: a shipped deliverable is the changelog's trace, never a check. A proof with no events still derives a state; only a stake with a `reverify_every_days` interval needs dated checks, and one with none reads stale.
