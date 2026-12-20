---
icon: network
---

# Graph Model

The graph is built from nodes and edges with structure driven by persisted relationships.

## Species

Current taxonomy has exactly 8 species.

| Level | Species | Role | React Flow node type |
|---|---|---|---|
| 1 | `flow` | Ordered sequence container | `flow` |
| 0 | `view` | Reusable page/screen | `view` |
| — | `data-model` | Data entity/table | `dataModel` |
| — | `api-endpoint` | API endpoint | `apiEndpoint` |
| — | `acceptance` | A testable promise: What (`title`), How (`metadata.gherkin`, one Given/When/Then), Why (`metadata.values`, Bain elements), with per-platform status in `metadata.platformStatuses`. Id prefix `AC-`. | `acceptance` |
| — | `decision` | an ADR-style decision record: Context (why), Decision (what), Consequences (how), with its own decision status (`metadata.decision_status`). Id prefix `DEC-`. | `decision` |
| — | `stake` | Something that matters about the product: a bug, a friction, a need, a requirement, a risk or a defect (`metadata.stake_species`), anchored to the anatomy by `concerns` edges. Id prefix `STK-`. | `stake` |
| — | `option` | One way to address a stake: never without a stake, weighed against the other options for it. Anchored to its stake by an outgoing `addresses` edge. Id prefix `OPT-`. | `option` |

Config source: [lib/config/species.ts](../lib/config/species.ts)

## Canvas Visibility (Journey Map)

- The canvas is the **Journey map** ([vision.md § Core Product](vision.md), [spec/maps.md](spec/maps.md)): it renders `flow` and `view` species as React Flow nodes over the full compose closure from the root — views chain the traversal onward, flows render as collapsed, expandable cards.
- `data-model` and `api-endpoint` remain persisted graph species, editable from panels and import/export. They render as standalone cards on the **System map** (`/project/[id]/maps/system`); on the Journey map they surface inline on View cards via embedded API actions and in the detail panel's Connections section.
- Cross-layer edges (`calls`, `displays`, `queries`) draw whenever both endpoints are visible.

Source: [components/maps/JourneyMap.tsx](../components/maps/JourneyMap.tsx), [lib/utils/journey-graph.ts](../lib/utils/journey-graph.ts), [components/graph/nodes/ViewNode.tsx](../components/graph/nodes/ViewNode.tsx)

## Library Views

Project library is available at `/project/[id]/library` with two browsing modes:

- **Gallery**: card grid with title, prefixed ID, species/status badges, platforms, and flow playlist preview.
- **Directory**: sortable table for `id`, `title`, `species`, `status`, and `used in` flow count.

Filtering:

- Species selection is owned by the **sidebar** (`?species=` deep links: `all` when absent, or one of `flow`, `view`, `data-model`, `api-endpoint`, `acceptance`, `decision`, `stake`, `option`); the in-page bar carries search and the display-mode toggle only.
- Search matches node title and description text.

Library source:

- [app/project/[id]/library/page.tsx](../app/project/[id]/library/page.tsx)
- [components/library/LibraryFilterBar.tsx](../components/library/LibraryFilterBar.tsx)
- [components/library/NodeCard.tsx](../components/library/NodeCard.tsx)
- [components/library/NodeTable.tsx](../components/library/NodeTable.tsx)

## Acceptances View

- **Acceptances** (`/project/[id]/acceptances`) — the parity matrix: acceptances grouped by the view/flow they cover, one status column per platform, filterable by platform/status/value/anchor/parity-gap. Editing (Gherkin, values, per-platform status) happens in the node detail panel.

## Pyramid View

- **Pyramid** (`/project/[id]/pyramid`) — the value-element gauge grid: four Bain tier sections (functional → emotional → life-changing → social impact), each rendering its value elements as cards showing the element's icon + label + per-platform delivery gauge + acceptance count. A platform chip row filters the gauges to a single platform (or all), and each element card links to the Acceptances matrix pre-filtered on that value (`?value=<id>`).

## Composition Model

### Root Node

- `project.root_node_id` is the explicit canvas anchor when present.
- If `root_node_id` is not set, the canvas infers roots from nodes with no incoming `composes` edge.

Source: [components/maps/JourneyMap.tsx](../components/maps/JourneyMap.tsx), [lib/utils/journey-graph.ts](../lib/utils/journey-graph.ts), [lib/data/types.ts](../lib/data/types.ts)

### Playlist Expansion

- Persisted parent/child links are `composes` edges.
- Child ordering is read from `node.metadata.playlist.entries`.
- When playlist entries do not reference all compose-edge children, missing children are appended after playlist-derived ordering.

Source: [components/maps/JourneyMap.tsx](../components/maps/JourneyMap.tsx), [lib/utils/journey-graph.ts](../lib/utils/journey-graph.ts)

The canvas walks the compose closure from the anchor (`project.root_node_id`, or inferred roots when absent): views are always rendered and chain the walk onward; flows are rendered as collapsed cards whose interiors (playlists) render only when expanded. Flows start collapsed, except that the first **top-level flow** (a flow reached without passing through another flow) auto-expands on initial load. Top-level expansion is accordion-style: opening one top-level flow collapses any other top-level flow already open.

Expanded flow children follow a strict alternating drill layout:

- Root children are rendered horizontally below the root.
- Level 2 children are rendered vertically below each level 1 node.
- Level 3 children are rendered horizontally below each level 2 node.
- The pattern continues alternating by depth.
- Vertical drill segments always use top/bottom handles for both `flow` and `view` nodes.

Layout is computed by **elkjs** (Eclipse Layout Kernel, layered algorithm). The page builds a flat list of nodes and compose edges with `position: {x:0, y:0}`, then an async `useEffect` calls `computeElkLayout()` which runs the ELK layered algorithm and returns positioned nodes.

Layout source: [lib/utils/elk-layout.ts](../lib/utils/elk-layout.ts)

Source: [components/maps/JourneyMap.tsx](../components/maps/JourneyMap.tsx), [lib/utils/journey-graph.ts](../lib/utils/journey-graph.ts)

### Node Reuse

- `view` and `flow` nodes are reusable and can appear multiple times across playlists.
- Reuse is many-to-many: a single node can be referenced by many flow playlists, and one flow playlist can reference many nodes.
- The source of truth for sequence semantics is the playlist (`metadata.playlist.entries`), while `composes` edges provide structural connectivity.
- The detail panel's where-used UI derives reverse references by scanning all flow playlists.

Source: [components/panels/NodeDetailPanel.tsx](../components/panels/NodeDetailPanel.tsx), [lib/utils/where-used.ts](../lib/utils/where-used.ts), [lib/data/types.ts](../lib/data/types.ts)

### Playlist Entry Types

`flow` nodes store ordered playlist data in `node.metadata.playlist.entries`.

| Entry Type | Required Fields | Notes |
|---|---|---|
| `view` | `view_id` | Reference to an existing view node |
| `flow` | `flow_id` | Reference to an existing flow node (cycle-checked before persist) |
| `condition` | `label`, `if_true`, `if_false` | Two branch lists, each a recursive `PlaylistEntry[]` |
| `junction` | `label`, `cases[]` | Each case has `label` + `entries: PlaylistEntry[]` |

Editing source: [components/panels/PlaylistEditor.tsx](../components/panels/PlaylistEditor.tsx), [components/panels/PlaylistEntryRow.tsx](../components/panels/PlaylistEntryRow.tsx)

Type source: [lib/data/types.ts](../lib/data/types.ts)

## Status Model

Statuses are configured in:

- [lib/config/statuses.ts](../lib/config/statuses.ts)

The lifecycle vocabulary is seven statuses:

| Status | Meaning |
|---|---|
| `idea` | Raw capture — request, intuition, opportunity. The inbox. |
| `discovery` | Actively being made ready to deliver, via design or specification. |
| `backlog` | Ready to be delivered; waiting to start. |
| `development` | Being implemented or executed. |
| `releasing` | Implementation done; awaiting validation (QA) or effective release/distribution. |
| `live` | Fully available. |
| `archived` | Retired from the working set. |

The table reads top to bottom as the usual path, but transitions are documented, not enforced — `status` stays a free assignment, and a node can jump or move backwards without ceremony.

Being blocked is not a status. A node stalled by a dependency keeps its lifecycle status and sets `metadata.blocked_by`: non-empty means *blocked at the current status*. The value is a node id (rendered as a link in the detail panel) or free text naming the dependency; absence means unblocked.

Status is orthogonal to the **stage** axis (`metadata.stage`: `beta`, `monitoring`, `deprecated` — [lib/config/stages.ts](../lib/config/stages.ts)), which qualifies *exposure* of something already built and is unchanged by this vocabulary.

**Legacy** (since bundle `schema_version` 3): `prioritized` reads as `backlog`, and `blocked` reads as `development` with `blocked_by` set. The one-time migration also remapped old `backlog` to `idea` — the id survives with a different meaning (the old `backlog` was the unprioritized pile; the new one means ready to deliver), which is why that remap is keyed on the version bump rather than being a parse-time alias. Journal history keeps the old ids as written, and parsers accept them forever — see [spec/bundle-format.md](spec/bundle-format.md) § Schema Versioning.

Rollup behavior:

- `acceptance` is the primary carrier of stored per-platform status values (`metadata.platformStatuses`).
- `view` also stores `metadata.platformStatuses`, but this is now a deprecated fallback: it is authoritative only while no acceptance covers the view (see `covers` under Edge Types).
- `flow` status is computed for display by recursively walking playlist entries and aggregating descendant view platform statuses, including nested sub-flows and branch entries.
- `data-model` and `api-endpoint` use single lifecycle status.

Sources:

- [lib/utils/platform-status.ts](../lib/utils/platform-status.ts)
- [components/panels/NodeDetailPanel.tsx](../components/panels/NodeDetailPanel.tsx)
- [components/maps/JourneyMap.tsx](../components/maps/JourneyMap.tsx), [lib/utils/journey-graph.ts](../lib/utils/journey-graph.ts)

## Decisions

`decision` (§ Species) is an ADR-style record — Context/Why, Decision/What,
Consequences/How — carrying its own status vocabulary in
`metadata.decision_status`, distinct from the node lifecycle:

| `decision_status` | Meaning |
|---|---|
| `proposed` | Drafted, under consideration. |
| `approved` | Agreed — but not yet reality. |
| `enacted` | In effect: the implementing change shipped. |
| `rejected` | Considered and declined. *(terminal)* |
| `deprecated` | Was enacted; no longer recommended, nothing replaces it. *(terminal)* |
| `superseded` | Replaced by a later decision (see the `supersedes` edge). *(terminal)* |

As with the node lifecycle above, the table reads top to bottom as the usual
path, but transitions are documented, never enforced.

**Lifecycle sync.** The node's global `status` stays meaningful — every
existing surface (library badges, filters, counts) keeps working without
branching by species — via `lifecycleStatusForDecision(decisionStatus)`:

| `decision_status` | Synced `status` |
|---|---|
| `proposed` | `discovery` |
| `approved` | `backlog` |
| `enacted` | `live` |
| `rejected` / `deprecated` / `superseded` | `archived` |

The mapping is applied at write time by the decision editor (and documented
for agents/CLI); the validator cross-checks it as the `decision-lifecycle-mismatch`
**warning**, never an error — a hand-edited bundle must not brick on a stale
sync.

`metadata.decided_at` (optional, ISO 8601) exists so a historical backfill can
date a decision correctly: a bulk-imported `node.created` journal event
carries the backfill run's timestamp, not the day the decision was actually
made — `decided_at` is the only place the real date lives.

Decisions carry no `platforms` (an empty array, exempt from the
platforms-non-empty validator error — see [spec/bundle-format.md](spec/bundle-format.md))
and are excluded from delivery/coverage rollups and from the Journey/System
maps by construction (see the Taxonomy Update Checklist note below).

Model source: [packages/schema/src/decision.ts](../packages/schema/src/decision.ts).

Decision surfaces:

- **Decision Log** (`/project/[id]/decisions`) — decisions newest-first (by
  `decided_at`, falling back to journal `node.created`), decision-status
  badge, filter chips by decision status, supersession chains rendered
  inline.
- **Node detail panel** (`components/panels/NodeDetailPanel.tsx`) — Context
  and Consequences textareas, the decision-status dropdown, `decided_at`, and
  the supersedes/generates/impacts connections.
- **Library** (`/project/[id]/library`) — gallery card and directory row like
  any other species; the decision-status badge stands in for platform chips.
- **Not present**: the canvas (Journey/System maps) and the Delivery board —
  same posture as acceptance today (no custom Canvas registration; excluded
  from `SPECIES_OPTIONS` / map-kind species defaults).

## Stakes

`stake` (§ Species) is one node for everything that matters about the product
and is not yet part of it: the unit the whole chain from signal to proof hangs
off ([rfcs/stake-architecture.md](rfcs/stake-architecture.md)). What kind of
stake it is lives in `metadata.stake_species`, a field of its own because
*species* already names the node kind:

| `stake_species` | Faces | What it is |
|---|---|---|
| `bug` | the user's value | Something expected to work one way that does not. |
| `friction` | the user's value | Something that works as designed and still gets in the way. |
| `need` | the user's value | A value people expect, want or would enjoy. |
| `requirement` | quality and obligation | An obligation from outside, such as GDPR. |
| `risk` | quality and obligation | A threat that can only be mitigated. |
| `defect` | quality and obligation | A flaw of our own making that leaves a threat. |

Seven optional metadata fields, all additive (no `schema_version` bump):

- `stake_species` — one of the six above. Missing is legal and warned about.
- `provenance` — `observed` (seen in the world; the default when absent) or
  `anticipated` (reasoned about ahead of it). An anticipated stake is never a
  bug or a friction: nothing exists yet to have one.
- `catalog` — `{ source: "kritik" | "values", id }`, a link into a catalog by id
  only: a Kritik criterion id (`SAF-01`) for a requirement, risk or defect, a
  value id (`reduces-anxiety`) for a bug, friction or need. Nothing else is
  copied from the catalog.
- `evidence` — `{ event_id?, quote?, voice?, date? }[]`, the signals behind the
  stake, one entry per `request.filed` qualified into it. The durable half of
  the signal-to-stake link ([spec/journal.md § Signals](spec/journal.md#signals));
  a signal a stake cites is closed in the backlog.
- `felt`, `matters`, `frequency` — bug, friction and need only. `felt` is how the
  person feels it (`expected`, `wanted` or `delight`; a bug is always
  `expected`), `matters` how much addressing it matters (4 down to 1, worded per
  felt kind), `frequency` how often it comes up (`rare`, `some`, `often`).
- `reverify_every_days` — a positive number of days, on any stake. The verified
  half of the proof expires this many days after the latest check. Absent means
  it does not expire. Clearing the field in the editor removes the key.
- `verified_criterion_version` — a requirement, risk or defect linked to a Kritik
  criterion: the criterion's `version` when it was last verified. The criterion
  moving past it reads the verification as stale. Written by the agent or the
  MCP tool, not by the editor, and dropped when the species or the link stops
  fitting.

**Evaluation.** A stake carries no score of its own: its species picks the
reference that reads it, and a reference declares the species it reads. A bug,
friction or need is weighed on the value pyramid (`value-contribution@2`
declares them, and its stake assessments live in the built-in `stakes` matrix,
see [spec/bundle-format.md § Weighing](spec/bundle-format.md#weighing)). A
requirement, risk or defect is read against a Kritik criterion, and its
criticality (the criterion's `default_impact` and `weight`, and the severity of
the finding that raised it) is read when asked, never stored on the stake and
never written as an assessment. Mattering, a pyramid level and a Kritik
criticality are three scales about three things: nothing sums or ranks across
them, and frequency is shown, not sorted by.

**Lifecycle.** The node's own `status` is the stored lifecycle, limited to
`idea` (proposed, not reviewed: every agent write lands here), `discovery`
(accepted by a person) and `archived` (closed, dismissed or parked). The state a
stake stands in (raised, considered, promised, verified-not-delivered,
partly-addressed, addressed) is derived from the graph and never stored.
The validator warns on any other stored status (`stake-lifecycle`).

**State and proof.** `deriveStakeProof`
([packages/schema/src/stake-proof.ts](../packages/schema/src/stake-proof.ts))
reads a stake's state off the graph: the answer a decision chose, the definition
of done (the acceptances that address the answer option, or a requirement's Kritik
criterion), and per platform whether the verified half holds (an acceptance at
`releasing` or `live`) and the answer is delivered (`live`), with the verification
going stale when `reverify_every_days` runs out or the criterion moves to a newer
version. An archived stake derives no state. The rules are in
[spec/bundle-format.md § Stake proof](spec/bundle-format.md#stake-proof).

**Anchor.** A stake points at the part of the product it is about with
outgoing `concerns` edges to a `flow`, `view`, `data-model` or `api-endpoint`.
A stake with none is legal while it waits on an unnamed target, and warned
about (`stake-unanchored`). `concerns` never reaches an acceptance or a
decision, and `impacts` stays decision-only.

Stakes carry no `platforms` (an empty array, exempt from `platforms-non-empty`),
store no product (they show under every product scope, as decisions do), and
are excluded from delivery and parity roll-ups and from the Journey, System and
Screens maps by construction (see the Taxonomy Update Checklist note below).

Model source: [packages/schema/src/stake.ts](../packages/schema/src/stake.ts).

Stake surfaces:

- **Node detail panel** — a Stake group: the derived state as a read-only chip
  with a mark per platform (verified, delivered or stale), then kind, provenance,
  the catalog link, felt, matters and frequency for a bug, friction or need (or
  a requirement's, risk's or defect's read-only Kritik criticality), the
  re-verify interval and the three-value lifecycle; the `concerns` line sits in
  the Relations group. The state reads the journal, the product scope and the
  project's quality and weighing sections; a project that embeds no Kritik
  library cannot show a requirement as stale for a newer criterion version.
- **MCP** — `stake_proof` returns the same proof for one stake or every stake.
- **Library** (`/project/[id]/library?species=stake`) — gallery card and
  directory row like any other species; kind, provenance and lifecycle badges
  stand in for platform chips on the card, and the directory row carries the
  kind (and an "Anticipated" marker) beside the title. **New node** asks for the stake kind.
- **Not present**: the canvas maps and the Delivery board, and no dedicated page.

## Options

`option` (§ Species) is one way to address a stake: a candidate answer, never
without the stake it answers ([rfcs/stake-architecture.md § 7](rfcs/stake-architecture.md)).
It is a graph species of its own, so it can carry a description, be linked and
be searched; several options can address one stake, and a decision selects one.

Two optional metadata fields, both additive (no `schema_version` bump):

- `suggested_by` — on an option: the id of the `request.filed` journal event
  that seeded it. A string only; the link back to a signal. A name that matches
  no journal event is warned about (`option-suggested-by-dangling`).
- `closed_options` — on a decision: `{ option_id, reason }[]`, the options that
  lost, each with the reason it lost. The reason is what a later reader needs;
  the loser is not deleted.

**Lifecycle.** The node's own `status` is the stored lifecycle, limited to
`idea`, `discovery` and `archived`, as for a stake. Selected, closed and open
are read from the decision, never stored. The validator warns on any other
stored status (`option-lifecycle`).

**The stake.** An option points at the stake it addresses with an outgoing
`addresses` edge. An option with none is warned about (`option-unaddressed`).

**Answer type.** What kind of answer an option is comes from the kind of stake
it addresses, through a table and nothing stored on the option: a bug is
answered by a **fix**, a friction by an **enhancement**, a need by a
**feature**, a requirement by **diligence**, a risk by a **mitigation** and a
defect by a **resolution**. An option addressing stakes that ask for different
answers is warned about (`option-mixed-answer-types`).

**The decision.** A decision `impacts` the stake it settles and `generates` the
option it selects. A decision settles one stake and selects one option; more is
warned about (`decision-multiple-stakes`, `decision-multiple-options`), as is a
generated option that does not address the stake the decision impacts
(`decision-option-not-addressing`), a stake with more than one approved or
enacted decision (`stake-multiple-decisions`) and a `closed_options` entry that
names no option (`decision-closed-option-unknown`).

**Reading the decision.** Everything about the outcome is derived from the graph
and stored nowhere but on the decision itself (`packages/schema/src/option.ts`).

- A decision **settles** its stake when it reads approved or enacted. A proposed,
  rejected, deprecated or superseded decision settles nothing.
- The stake's **answer** is the option its settling decision generates. If two
  decisions settle one stake (the validator warns), the latest `decided_at`
  wins, then the id, and the reader names the others.
- An option's **closure** for a stake is `selected` when the settling decision
  generates it, `closed` when that decision generates another option (with the
  reason from `closed_options`, when it gave one), and `open` otherwise. A
  decision that stops settling reopens every option.
- An acceptance reads as a **promise** when an approved or enacted decision
  generates it, directly or through the option it addresses, or when it is
  already `live` on a platform it applies to. An archived acceptance is never a
  promise. An acceptance at `idea` or `discovery` that is not a promise is a
  **candidate**.

**Writing the decision.** The select-option plan (`planSelectOption`, behind the
MCP tool `decide_option`) creates the decision at approved or enacted with the
reason as its `context`, an `impacts` edge to the stake and a `generates` edge
to the option. It closes every other non-archived option addressing the stake,
with a reason each (a default one when none was given, handed back to a person).
A stake that already has a settling decision is refused unless the plan
supersedes it: the old decision moves to `superseded` through an ordinary
update, so the journal records `decision.status_changed`, and the new decision
gets a `supersedes` edge to it.

Options carry no `platforms` (an empty array, exempt from `platforms-non-empty`),
store no product (they show under every product scope), and are excluded from
delivery and parity roll-ups and from the Journey, System and Screens maps by
construction.

Model source: [packages/schema/src/option.ts](../packages/schema/src/option.ts).

Option surfaces:

- **Node detail panel** — an Option group: the answer type (read, never
  stored), where the option stands on each stake it addresses (selected, closed
  with the reason, or open; read only), the acceptances that address it with
  their role (promise or candidate), `suggested_by` read only, and the
  three-value lifecycle; the `addresses` line sits in the Relations group.
- **Library** (`/project/[id]/library?species=option`) — gallery card and
  directory row like any other species; the lifecycle badge stands in for
  platform chips. **New node** creates an option at `idea` with no platforms.
- **Decision Log** — the decision row's related tiles are split by what they
  point at: impacted surfaces and impacted stakes, generated acceptances and
  generated options.
- **Not present**: the canvas maps and the Delivery board, and no dedicated page.

## Products

A project describes a *family* of apps sharing one graph — an end-user app, a web-only back office, a public API — not one product with three platforms. A **product** names one app in that family and the platforms it may ship on.

Definitions live at `project.metadata.products: ProductDefinition[]` (`id`, `title`, `description?`, `platforms[]`, `web_formats?`, `root_node_id?`), following the stored-maps precedent exactly: an additive optional field in an already-catchall object, so no `schema_version` bump.

Membership is stored by some species and derived by others:

| Species | Membership |
|---|---|
| `flow`, `view` | **Stored** in `node.metadata.product` — one product id |
| `acceptance` | **Anchors first** — the products of the views/flows its `covers` edges reach. Stored `metadata.product` answers only for an acceptance that covers nothing |
| `data-model`, `api-endpoint` | **Derived** from consumers — a walk out of the membership-bearing flows and views along `calls` / `displays` / `queries`, each edge in its stored direction, hopping only into system-layer targets. Producers MUST NOT store `metadata.product` |

Shared substrate is the norm, so the system layer never claims a product of its own, and a restriction is not a partition — a data model two products both reach appears in both.

An absent answer is a **triage state**, not "applies everywhere". An unassigned flow, view, or anchorless acceptance appears under "All products" only. An *orphan* data model or endpoint — reached by no consumer — stays visible under **every** scope instead, because burying the node that most needs attention is the failure this model exists to end ([spec/maps.md](spec/maps.md) § Orphans).

Each product may carry its own journey anchor, and the map resolves it in strict order — the map definition's `root_node_id`, then the product's, then `project.root_node_id` ([spec/maps.md](spec/maps.md) § Product Scope). That middle level is what makes a product an app rather than a tag: Admin opens on Admin's own front door.

A project declaring **no** products behaves exactly as it did before products existed: one implicit product spanning every platform, every node in it, no warnings, no migration.

Normative text — the definition, membership, and the ten warning-severity validator rules: [spec/bundle-format.md](spec/bundle-format.md) § Products.

Projections: [packages/schema/src/products.ts](../packages/schema/src/products.ts) (`resolveProducts`, `productOf`, `productPlatforms`, `effectiveNodePlatforms`, `productWebFormats`, `buildProductUsageIndex` / `productsUsingNode`).

App-side scope resolution (the one membership answer every surface asks): [lib/utils/product-scope.ts](../lib/utils/product-scope.ts), [lib/hooks/useProductScope.ts](../lib/hooks/useProductScope.ts).

## Platforms

Platforms are configured in:

- [lib/config/platforms.ts](../lib/config/platforms.ts)

Nodes target one or more platforms; per-platform notes/statuses/screenshots are stored in node metadata, keyed by platform.

**`node.platforms` stays authoritative.** A product supplies a *menu* — the platforms that product may ship on — and readers intersect rather than trust: `effectiveNodePlatforms(node, product)` returns `node.platforms ∩ product.platforms` in `PLATFORM_IDS` order, so a platform outside the menu drops out of the display instead of corrupting it. That is why containment is a validator **warning** and never an error (§ Products).

### Slots versus platforms

A **platform** is where a view ships, and it carries a status. A **slot** is where a screenshot lives: a platform, or one format of `web`. The two differ only for `web`, which can split into a `mobile` and a `desktop` slot (`FORMAT_IDS`, shown in that order).

- **A format never has a status.** Status, notes, parity and delivery stay per platform, so a view live on `web` is live on every web format. A format is a second axis of screenshots only.
- **A product declares its formats**, in `web_formats` on its definition, a menu like `platforms`. Without it `web` is one plain slot, and nothing changes.
- **A web app that installs (a PWA) is `web` with formats**, not `ios` or `android`: those name a native build, and a PWA ships once to every device.
- **`platformScreenshots.web` is the web shot with no format**, never a copy of a format shot. Format shots are in `metadata.webFormatScreenshots` and `webFormatScreenshotMeta`, so a project without formats stores exactly what it stored before.
- **An event that names no slot belongs to none.** A screenshot event with an unknown format, a format on a platform other than `web`, or an unknown platform is skipped by every reducer, and the cross-check says nothing about it.

Normative text: [spec/bundle-format.md](spec/bundle-format.md) § Web formats and § Asset Values; events: [spec/journal.md](spec/journal.md) § Event Vocabulary. The resolver that says which slots a view is expected to fill, `shotSlotsOf`, is in [packages/schema/src/screenshots.ts](../packages/schema/src/screenshots.ts).

### The arity rule

A surface never picks a per-platform shape for itself; it counts. The scope's platform menu — `productPlatforms(project, productId)` — is the sole input:

| Effective platforms | Shape |
|---|---|
| ≥ 2 | The aggregate plus one ring / column / tab per platform |
| 1 | A single bar (or a single column headed `Status`), carrying no platform name |
| 0 | The same single bar — availability is simply not a tracked dimension here (a CLI, a public API) |

**1 and 0 render identically, deliberately.** At arity 1 the aggregate and the lone platform ring carry the same numbers, and a lone ring standing beside three-ring cards from another scope reads as *data missing* rather than *absent*; at arity 0 there is nothing that could be missing, so the same bar says so without inventing a third shape. A project declaring no products resolves to every platform, so the ≥ 2 row is today's rendering unchanged.

The threshold is written once, in `platformAvailabilityShape` ([lib/utils/product-scope.ts](../lib/utils/product-scope.ts)); the switch over it is [components/graph/nodes/PlatformAvailability.tsx](../components/graph/nodes/PlatformAvailability.tsx), which every platform-bearing surface composes rather than choosing a shape itself. Platform filters and detail-panel tabs read the same arity and hide themselves at ≤ 1.

### Shape versus fact

Two different questions read two different sources. Swapping them breaks the degenerate case, so the distinction is load-bearing:

| Question | Read |
|---|---|
| *How many columns / rings / tabs does this surface show?* | `scope.platforms` — the scope's **menu** |
| *What does this node actually ship on?* | `scopedPlatforms(node, scope)` — the node's own `platforms`, intersected with the menu of **the node's own product** |

`scopedPlatforms` intersects against the node's product, not the scope's list, and that is the whole delivery fix: under "All products" the scope's list is the union of every product, so intersecting a node against *it* would leave a web-only admin view contributing to the Android column exactly as it did before products existed.

Source:

- [lib/data/types.ts](../lib/data/types.ts)
- [lib/utils/product-scope.ts](../lib/utils/product-scope.ts)

## Edge Types

| Edge Type | Use |
|---|---|
| `composes` | Composition hierarchy and ordered flow sequences |
| `calls` | View/flow to API relationship (either direction — `calls` names the initiator), or API endpoint to API endpoint (first-party endpoint fanning out to internal/external APIs) |
| `displays` | View to data-model relationship |
| `queries` | API to data-model relationship |
| `covers` | Acceptance to view/flow relationship — anchors a testable promise to the surface(s) it covers |
| `supersedes` | Decision to decision — the source replaces the target; recording it also moves the target to `decision_status: superseded` |
| `generates` | Decision to acceptance \| option — the decision produced this testable promise, or selected this option |
| `impacts` | Decision to flow \| view \| data-model \| api-endpoint \| stake — the decision affects this existing node (or spawned it), or settles this stake |
| `concerns` | Stake to flow \| view \| data-model \| api-endpoint — the part of the product's anatomy the stake is about |
| `addresses` | Option to stake, acceptance to stake, or acceptance to option — what answers a stake: an option names the stake it addresses, and an acceptance names the stake it settles or the option it carries out |

`generates` and `impacts` stay disjoint **by pair**: no source and target
species is admitted by both, so an acceptance is *generated* by a decision,
never merely *impacted*, and an option is *generated*, never impacted. What a
decision edge means now depends on its target species, not on the edge type
alone: `impacts` reaches the anatomy or a stake (what the decision acts on),
`generates` reaches an acceptance or an option (what it produced). Consumers
must read both endpoints, and never infer an edge's meaning from its type.

Config source: [lib/config/edge-types.ts](../lib/config/edge-types.ts)

Edges are authored from a node's panel as well as from the maps: the Relations
group derives one **relation line** per admissible direction of each edge type
from this same grammar ([lib/utils/relation-lines.ts](../lib/utils/relation-lines.ts)),
and the `+` on a line may only reach the species the grammar admits there.
`composes` has no line — it is the playlist's edge, and `PlaylistEditor` owns
that write — and `covers` is written through acceptance intake rather than the
generic edge path, because attaching one changes an acceptance's derived
product membership.

Rendering mapping source: [lib/utils/journey-graph.ts](../lib/utils/journey-graph.ts), [lib/utils/system-graph.ts](../lib/utils/system-graph.ts)

`calls` edges between a view and API endpoint are projected into View card UI.
The edge's direction names the *initiator*, so both directions are legal and
mean different things:

- API -> View: inbound/read affordance (`cloud-download` icon) — the server
  opens the channel: a webhook, a server-sent events stream, a push.
- View -> API: outbound/write affordance (`cloud-upload` icon) — the view
  initiates the request.

Because `calls` runs upward as well as downward, anything that walks it must say
which direction it means. `buildProductUsageIndex`
([packages/schema/src/products.ts](../packages/schema/src/products.ts)) restricts
hops to system-layer targets for exactly this reason — a direction-blind walk
would climb an inbound edge back up into another product's views.

`calls` edges between two API endpoints (a first-party endpoint fanning out to
internal/external APIs) have no view endpoint to project onto, so they surface only
on the System map (`/project/[id]/maps/system`), drawn between the two endpoint cards.

Source: [components/maps/JourneyMap.tsx](../components/maps/JourneyMap.tsx), [lib/utils/journey-graph.ts](../lib/utils/journey-graph.ts), [components/graph/nodes/ViewNode.tsx](../components/graph/nodes/ViewNode.tsx)

`covers` — acceptance → view | flow. Zero covers edges = product-level
acceptance (legal, not an orphan). Stored per-platform status lives on
acceptances; a covered view's per-platform status is computed from its
covering acceptances, falling back to the view's stored `platformStatuses`
when uncovered (spec §3.4).

Source: `packages/schema/src/acceptance.ts` (projections; not yet consumed by
the app's status rollups — see the Surfaces plan).

## Node And Edge Components

Node registration is in:

- [components/graph/Canvas.tsx](../components/graph/Canvas.tsx)

Current custom registrations:

- `flow` -> `FlowNode`
- `view` -> `ViewNode`
- `dataModel` -> `DataModelNode`
- `apiEndpoint` -> `ApiEndpointNode`

`dataModel` and `apiEndpoint` remain registered node types for compatibility, but the current project page renderer does not add those species into `visibleNodes`.

`acceptance` nodes and `covers` edges have no custom Canvas registration yet — they render with generic node/edge components, and the map-kind defaults exclude them (see the dated note under the Taxonomy Update Checklist).

`decision` nodes and the `supersedes`/`generates`/`impacts` edges have no custom Canvas registration either, same posture — the map-kind defaults exclude them too (see the 2026-08-03 note under the Taxonomy Update Checklist).

`stake` nodes and the `concerns` edge have none either, and the map-kind defaults exclude them (see the 2026-11-22 note under the Taxonomy Update Checklist).

`option` nodes and the `addresses` edge have none either, and the map-kind defaults exclude them (see the second 2026-11-22 note under the Taxonomy Update Checklist).

Edge registration is also in [components/graph/Canvas.tsx](../components/graph/Canvas.tsx).

## Taxonomy Update Checklist

1. Update config array in `lib/config/*`.
2. Update graph builders and rendering filters in [lib/utils/journey-graph.ts](../lib/utils/journey-graph.ts) and [lib/utils/system-graph.ts](../lib/utils/system-graph.ts).
3. Update Canvas registrations in [components/graph/Canvas.tsx](../components/graph/Canvas.tsx).
4. Update forms/panels that branch by species.
5. Update seed data in [seed/pebbles.json](../seed/pebbles.json).
6. Update this document.

2026-07-19 — acceptance/covers: steps 3–4 deferred to the Surfaces plan
(docs/superpowers/specs/2026-07-19-acceptance-value-model-design.md §9);
maps exclude acceptances by default. Step 1 is done ([lib/config/species.ts](../lib/config/species.ts),
[lib/config/edge-types.ts](../lib/config/edge-types.ts)); step 2 needed no
change — `journey` and `system` map kinds' species defaults in
[packages/schema/src/maps.ts](../packages/schema/src/maps.ts) exclude
`acceptance`, so `lib/utils/journey-graph.ts` and `lib/utils/system-graph.ts`
have no acceptance-specific branches. `lib/utils/graph-build.ts` already maps
`acceptance` to React Flow node type `"acceptance"` as a forward-fix
placeholder for when Canvas registration lands. Step 5 is done (seed).

2026-08-02 — products: a product is project metadata, not a species, so this
change touches the checklist sideways. Step 1 is done, but not in
`lib/config/*` — the definitions are *data*
([spec/bundle-format.md](spec/bundle-format.md) § Products), and the config
files stayed untouched precisely because a product is authored per project
rather than compiled in. Step 2 needed no change: membership never joins the
graph builders, it restricts the node list handed to them
(`nodeInProduct` / `mapScopedNodes`, [packages/schema/src/products.ts](../packages/schema/src/products.ts)
and [maps.ts](../packages/schema/src/maps.ts)),
so [lib/utils/journey-graph.ts](../lib/utils/journey-graph.ts) and
[lib/utils/system-graph.ts](../lib/utils/system-graph.ts) have no
product-specific branches. Step 3 needed none either — no new node or edge
type. Steps 5 and 6 are done ([seed/pebbles.json](../seed/pebbles.json) gains a
web-only `admin` product beside the three-platform `app`, so the example
project exercises both arities of the rule below; this document, above). **Step 4 is deferred**: no form or panel writes `metadata.product`
today, so products are authorable only by an agent or by hand-editing a bundle
— the P3 milestone ([rfcs/products.md](rfcs/products.md) § Phased plan) owns
the product manager, the picker in the node forms, and bulk reassignment. Also
deferred: the **per-surface product override**. The global scope in the sidebar
is the whole of it for now; every projection already takes the product as an
argument and every surface already resolves through `useEffectiveProduct`, so
that milestone changes one function to `override ?? global` and adds a control.

2026-08-03 — decisions: steps 1, 2, and 4 are done; step 3 (Canvas
registration) is **deferred**, same posture as acceptance — no custom node/edge
components for `decision`/`supersedes`/`generates`/`impacts` yet. Step 2
needed no change: the `journey` and `system` map kinds' species defaults in
[packages/schema/src/maps.ts](../packages/schema/src/maps.ts) (`KIND_DEFAULTS`)
list species explicitly and do not include `decision`, so
[lib/utils/journey-graph.ts](../lib/utils/journey-graph.ts) and
[lib/utils/system-graph.ts](../lib/utils/system-graph.ts) needed no
decision-specific branches. `lib/utils/graph-build.ts` already maps `decision`
to React Flow node type `"decision"` and `supersedes`/`generates`/`impacts` to
their own edge types, as forward-fix placeholders for when Canvas
registration lands (same pattern as `acceptance`/`covers`). Step 1 is done
([lib/config/species.ts](../lib/config/species.ts),
[lib/config/edge-types.ts](../lib/config/edge-types.ts)). Step 4 is done: the
node detail panel branches on `node.species === "decision"` for the
Context/Consequences/decision-status/`decided_at` editor and the
supersedes/generates/impacts connections, and the library gallery card swaps
in the decision-status badge. **Step 5 is done**: `seed/pebbles.json` carries
a worked example exercising the full edge grammar (`DEC-adopt-glyph-wobble`
supersedes `DEC-linear-glyph-fade`, generates an acceptance, impacts a view),
and `seed/arkaik-self-map.json` carries cycle 1's own standing decisions
(§7 of
[2026-08-03-decisions-species-design.md](superpowers/specs/2026-08-03-decisions-species-design.md)).
Step 6 is this note.

2026-11-22 — stakes: steps 1, 2, 4 and 5 are done; step 3 (Canvas registration)
is **deferred**, same posture as decision. Step 1 is done
([lib/config/species.ts](../lib/config/species.ts),
[lib/config/edge-types.ts](../lib/config/edge-types.ts), the species icon, hue
and shape, and the relation-line labels). Step 2 needed no change: the
`KIND_DEFAULTS` of the `journey`, `system` and `screens` map kinds in
[packages/schema/src/maps.ts](../packages/schema/src/maps.ts) are allow-lists
that do not include `stake`. `lib/utils/graph-build.ts` maps `stake` to the
unregistered React Flow node type `"stake"` and `concerns` to its own edge type
as forward-fix placeholders. Step 4 is done: the node detail panel gets a
`StakeEditor` group, the Library card swaps the platforms block for the stake
badges, and **New node** asks for the stake kind and offers no platforms. A
stake created from a panel's Relations "link new" has `stake_species` left
unset: the validator warns and the panel offers the picker. Step 5 is done:
`seed/pebbles.json` carries one friction anchored to `V-pebble-detail`. Step 6
is this note.

2026-11-22 — options: steps 1, 2, 4 and 5 are done; step 3 (Canvas
registration) is **deferred**, same posture as stake. Step 1 is done
([lib/config/species.ts](../lib/config/species.ts),
[lib/config/edge-types.ts](../lib/config/edge-types.ts), the species icon, hue
and shape, the answer-type labels in
[lib/config/answer-types.ts](../lib/config/answer-types.ts) and the
relation-line labels, where `generates` now reads "Generates" because it also
reaches an option). Step 2 needed no change: the `KIND_DEFAULTS` of the
`journey`, `system` and `screens` map kinds are allow-lists that do not include
`option`. `lib/utils/graph-build.ts` maps `option` to the unregistered React
Flow node type `"option"` and `addresses` to its own edge type as forward-fix
placeholders. Step 4 is done: the node detail panel gets an `OptionGroup`, the
Library card swaps the platforms block for the lifecycle badge, **New node**
creates an option at `idea` with no platforms, and the Decision Log splits its
related tiles by target species. An option created from a panel's Relations
"link new" carries no metadata. Step 5 is done: `seed/pebbles.json` carries one
option addressing the slow-reveal friction. Step 6 is this note.
