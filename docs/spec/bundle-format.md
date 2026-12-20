---
title: "Spec: Bundle Format v2"
navTitle: "Bundle Format"
order: 1
icon: package
---

# Bundle Format v2

> Status: **Implemented** — v2 is the published contract at `public/schema/project-bundle.json`, generated from the canonical zod source in `packages/schema` ([toolchain.md](toolchain.md)). Implemented behavior is documented in [data-layer.md](../data-layer.md). This document remains the normative contract.
> The key words MUST, MUST NOT, SHOULD, and MAY are to be interpreted as in RFC 2119.

## Overview

A **ProjectBundle** is the interchange unit of the arkaik format: one JSON document carrying a project, its nodes, and its edges. Version 2 makes the format *versioned* and *extensible* while keeping every v1 bundle valid.

```ts
interface ProjectBundle {
  schema_version?: number;   // v2: contract version; absent means 1
  project: Project;
  nodes: Node[];
  edges: Edge[];
  journal?: JournalEvent[];  // v2: embedded interchange projection only — see spec/journal.md
}
```

Node, Edge, Project, playlist, platform, and status semantics are unchanged from v1 — see [graph-model.md](../graph-model.md) and the type definitions in `lib/data/types.ts`. v2 is strictly additive.

## Schema Versioning

| Rule | Detail |
|---|---|
| Field | `schema_version` (integer) at the bundle root |
| Absent | Consumers MUST treat a missing `schema_version` as `1` — every existing bundle remains valid |
| Reading newer | A consumer encountering a version above what it supports SHOULD import what it understands and MUST preserve unknown fields on re-export (no silent stripping) |
| Reading older | Consumers MUST migrate older versions through an explicit chain (today's implicit legacy handling in `normalizeBundle()`, `lib/data/local-provider.ts`, becomes step one of that chain) |
| Bumping | The version increments only for changes that alter how existing fields must be interpreted. Purely additive optional fields do not require a bump — with one exception below |

**Why v2 requires an explicit bump even though it is additive:** the published v1 JSON Schema declares `additionalProperties: false` on the bundle root and on `Project`. Any bundle carrying `schema_version`, `journal`, or `project.version` is *non-conformant to v1 by construction*. The v2 JSON Schema (generated from the canonical source, see [toolchain.md](toolchain.md)) relaxes this to "unknown fields are allowed and preserved."

**v3: status vocabulary overhaul** (`discovery` added; `prioritized`/`blocked` removed; `blocked_by` metadata; old `backlog` → `idea`). Migration stamps `schema_version: 3`.

**Known consumer defect to fix before v2 ships:** `rewriteBundleProjectId` (`lib/utils/export.ts`) reconstructs imported bundles as `{ project, nodes, edges }` and silently drops any other top-level key when an imported project's ID collides locally. All import paths MUST round-trip unknown fields.

## Project Additions

```ts
interface Project {
  // ... unchanged v1 fields (id, title, description?, root_node_id?, metadata?, timestamps)
  version?: string;          // v2, Level 1: current version label, e.g. "1.4.0" or "2026-07"
}
```

`project.version` is the *current* version label of the mapped product (free-form string; semver recommended, not required). Version *history* lives in the journal as `release.tagged` events — a Level 1 bundle carries only the label.

## Products

A project describes a *family* of apps sharing one graph — an end-user app, a web-only back office, a public API — not a single product with three platforms. A **product** names one app in that family and the platforms it can ship on:

```ts
interface ProductDefinition extends Record<string, unknown> {
  id: string;                // kebab-case, unique within the project
  title: string;
  description?: string;
  platforms: PlatformId[];   // the menu this product may ship on; MAY be []
  web_formats?: FormatId[];  // the screen formats its web views are captured in; see Web formats
  root_node_id?: string;     // this product's journey anchor
}
```

Definitions live at **`project.metadata.products: ProductDefinition[]`**, following the `project.metadata.maps` precedent ([maps.md](maps.md) § Storage) exactly: a purely additive optional field in an already-`catchall` object, so it requires **no `schema_version` bump**, and unknown fields on a definition are preserved and ignored.

A definition **declares** a product when its `id` is a non-blank string; `resolveProducts` drops everything else, and a dropped entry declares nothing. The two dropped shapes are reported in different places, by design. An `id` that is **missing or not a string** is a shape fault — `id` is required, so the parser rejects such a bundle and `validateBundle()` stays silent rather than repeating the rejection. An `id` that parses as a string but is **blank or whitespace-only** is well-shaped and reaches the validator, which reports it as `product-invalid-id` (§ Validation below). Duplicate ids resolve **first-wins**, so every projection stays deterministic on a bundle the validator has already warned about.

### Membership

| Species | Membership |
|---|---|
| `flow`, `view`, `acceptance` | **Stored** in `node.metadata.product` — one product `id` |
| `data-model`, `api-endpoint` | **Derived** from consumers; producers MUST NOT store `metadata.product` |

Shared substrate is the norm, so the system layer never claims a product of its own. Derived membership walks outward from **every node that stores membership** along `calls` / `displays` / `queries` edges, following each edge **in its stored direction** and hopping only into `data-model` and `api-endpoint` targets; every node so reached is used by that product. (In practice the walk starts at flows and views: `edge-semantics` admits none of those three edge types out of an acceptance, so an acceptance seeds nothing.) `productsUsingNode` (`@arkaik/schema`) is a lookup into an index built once per snapshot, never a per-card traversal.

Both restrictions are load-bearing. Following each edge in its stored direction keeps the walk pointed *down* into the system layer: the Journey renderer projects a `calls` edge sourced at an api-endpoint as a View's inbound/read affordance ([graph-model.md](../graph-model.md) § Edge Types), and a direction-blind walk would follow exactly that shape back up into another product's views. And any *undirected* formulation is all-pairs within a connected component, which would make a data model that only Admin touches report as used by the end-user app merely because the two products share some other model.

A node reached by no consumer belongs to no product. Consumers scoping by product MUST still show such orphans under every scope rather than hiding them — burying the nodes that most need attention is the failure mode this format exists to end ([maps.md](maps.md) § Orphans).

### Platforms

`node.platforms` stays authoritative; every existing projection keeps reading it unchanged. A product's `platforms` is a **menu**, and a node's list SHOULD be a subset of its product's. A violation is a **warning, never an error**, because the menu is edited independently of the node: narrowing Admin from `[web, ios]` to `[web]` is a product decision, and it MUST NOT fail CI on nodes nobody touched.

Readers intersect rather than trust: `effectiveNodePlatforms(node, product)` returns `node.platforms ∩ product.platforms` in `PLATFORM_IDS` order, so an out-of-menu platform drops out of the display instead of corrupting it — which is exactly why an error would buy no safety the intersection does not already provide.

`platforms: []` means availability is not a tracked dimension for this product (a CLI, a public API). Such a product carries a **single lifecycle status**: the intersection above is empty for every node in it, so there is no per-platform breakdown to render.

### Web formats

A web app used on phones and on computers has two screenshots of each view but one delivery. `FORMAT_IDS` is `["mobile", "desktop"]`, always shown in that order. A format is a second axis of **screenshots only**: it is not a platform, and **a format never has a status**. Status, parity and delivery stay per platform, so a view live on `web` is live on both formats. `PLATFORM_IDS` does not change.

`web_formats` is a **menu**, like `platforms`: it lists the formats a product's web views are captured in. Absent or empty means one `web` screenshot slot and no format, exactly as before formats existed. Removing a format hides its shots and deletes none. It is read only when `platforms` includes `web`; `productWebFormats(product)` returns the known ids in `FORMAT_IDS` order and `[]` otherwise, so a stale or malformed definition degrades rather than throws.

A web app that installs (a PWA) is the `web` platform with formats, not `ios` or `android`. Those two name a native build; a PWA ships once, to every device.

A **slot** is a place a screenshot lives: a platform, or one format of `web`. Where the shots are stored and how their events are read is in [§ Asset Values](#asset-values).

### The degenerate case

A bundle with **no `products` key behaves exactly as it did before products existed**: one implicit product spanning `PLATFORM_IDS`, every node in it, no warnings, and no migration. `productPlatforms(project, productId)` states the whole rule — a project declaring no products returns `PLATFORM_IDS`; `null` (All products) returns the union of every declared menu; a product id returns that product's own menu; and an unknown id resolves like `null`, because a stale scope MUST degrade rather than throw.

`MapDefinition.product` scopes a stored map to one product ([maps.md](maps.md) § MapDefinition), so "the therapist app map" is data rather than a parallel mechanism.

### Validation

Product findings are reported by `validateBundle()` at **warning severity only**, matching stored maps ([maps.md](maps.md) § Validation): a stale definition or a dangling membership must never fail an import or a CI gate. `validateBundle().valid` stays `true` for every finding below.

| Rule id | Severity | Fires when |
|---|---|---|
| `product-duplicate-id` | `warning` | Two stored definitions share an `id`; resolution is first-wins. Read from the stored array itself, so it needs no valid declaration |
| `product-invalid-id` | `warning` | A stored `id` is not kebab-case. A blank id is reported here and does **not** count as a declaration — it must not switch the gated rules on and bury the real problem |
| `product-unknown-reference` | `warning` | `node.metadata.product` names no declared product — **regardless of whether the project declares any** |
| `product-membership-wrong-species` | `warning` | `metadata.product` on any species other than flow, view, or acceptance — **regardless of whether the project declares any** |
| `product-platform-not-in-menu` | `warning` | `node.platforms ⊄ product.platforms`, for a node whose membership names a declared product |
| `unassigned-membership` | `warning` | A flow or view carries no membership, in a project that declares products |
| `acceptance-product-unassigned` | `warning` | An acceptance covers nothing *and* names no product, in a project that declares products. An acceptance that covers something derives its membership from the anchor |
| `acceptance-covers-span-products` | `warning` | An acceptance's `covers` anchors sit in two or more products, in a project that declares products |
| `product-web-formats-without-web` | `warning` | A stored definition has a non-empty `web_formats` and its `platforms` lack `web`. The formats are ignored |
| `screenshot-format-not-in-menu` | `warning` | A node holds a `webFormatScreenshots` shot whose format is not in its product's `web_formats`, when the node's product is declared. The shot is hidden, never lost |

**Five of the ten are ungated**, for two different reasons. `product-duplicate-id`, `product-invalid-id` and `product-web-formats-without-web` read the stored array itself, so they fire wherever `project.metadata.products` exists at all — which is precisely what keeps a blank id visible instead of swallowing it. `product-unknown-reference` and `product-membership-wrong-species` are statements about a single node's own stored field, true or false regardless of project state — the same posture that leaves `gherkin-species` and `values-species` ungated. The motivating case for the latter pair is the author who writes `metadata.product` on a handful of nodes before adding `project.metadata.products`; gating them would make exactly that mistake invisible.

**The other five require at least one declared product**, because "out of menu", "unassigned", and "spans two products" say nothing until something is declared. `screenshot-format-not-in-menu` is among them and stays silent for a node whose product is unknown.

The invariant that holds either way, and that the test suite asserts across every species: a bundle with no `products` key and no `metadata.product` on any node raises **zero** product findings.

Absent membership is a **triage state**, not "applies everywhere" — an unassigned flow, view, or anchorless acceptance appears under "All products" only, so the warnings above read as an inbox rather than as noise duplicated into every scope. Shape faults (`products` not an array, a definition missing `title`) stay where they belong, in the parser and the JSON Schema.

## Quality (Kritik)

A project MAY carry a `quality` section: the Kritik quality layer's own state (docs/rfcs/kritik.md § 4.1). It is a top-level bundle section rather than a seventh species — 88 criteria times a handful of surfaces would drown a product graph, and criteria are library content, not product anatomy.

```ts
interface ProjectBundle {
  // ... unchanged
  quality?: QualitySection;   // additive; schema_version stays 3
}

interface QualitySection extends Record<string, unknown> {
  framework_version: string;      // the pinned criteria pack
  library?: KritikLibrary;        // embedded on export; repos may pin it as a sidecar instead
  profile: { surfaces: SurfaceDef[]; domain_weights?: Record<string, number> };
  assessments: QualityAssessment[];   // latest per (criterion x surface)
  findings: QualityFinding[];
}
```

**The section is an interchange projection, not a stored file.** The sidecars under `docs/quality/` — `profile.json`, the `criteria.custom.json` overlay, and one `audits/<id>/` directory per run — are canonical in a repository, exactly as `journal.jsonl` is canonical while `journal[]` is only what `arkaik pack` embeds for transport ([journal.md](journal.md) § Interchange). `arkaik pack` and `arkaik restore` fold those sidecars into this key while they assemble a bundle (`arkaik open` inherits `pack`'s defaults), and **`docs/arkaik/bundle.json` is never rewritten to carry it** — a `quality` section is always a projection of the tree that produced it, never a second copy to keep in step. `--no-quality` opts out on either verb; `arkaik push` opts out by default, for the reason below. The flags are in [toolchain.md](toolchain.md) § the CLI.

The fold embeds the **effective** library — the pinned pack ⊕ this project's overlay — in `library`, because a consumer has no other source for the weights it must grade with: a section without one falls back to a synthesized library where every criterion weighs 1, and renders a matrix that silently disagrees with the project's own `matrix.json`. It also drops `severity` and `priority` from every finding, since both are derived (below) and storing either is a warning.

**What is folded is current state, not one audit.** `assessments` is latest-wins per (criterion × surface) across *every* audit on disk, and `findings` pools every audit's findings — so this section answers *where does the product stand*, while `docs/quality/audits/<id>/matrix.json` and `arkaik kritik matrix` answer *how did that audit go*. The two are meant to disagree: an open Critical from an earlier audit still caps its cell here even if the newest audit never re-scored that criterion, and a partial re-audit does not empty the matrix of everything it left alone. `arkaik pack --audit <id>` pins one audit's snapshot when the roll-up's question is the one you want.

**A criterion carries a `version`.** It is an integer from 1 that counts changes to the criterion's definition or level anchors while its id stays (`packages/kritik-library/SPEC.md` § 8). It is optional: a vendored older pack, a library rebuilt from assessment ids and a custom criterion that states none carry no version, and an absent or unusable `version` reads as 1. A stake stores the version it was last verified against (below), so the pack can tell it has moved on. `kritikCriterionVersion(id, library)` in `@arkaik/schema` reads it: the version, 1 when absent, `undefined` for an id the library does not list. The framework's own `version` does not move with a criterion's.

**Surfaces are not platforms.** `PLATFORM_IDS` names where a *view* ships; a Kritik **surface** is any independently assessable body of code — a database contract and an admin back-office are audit targets, not user platforms. The surface list is per-project, chosen at install, and a surface MAY carry an optional `platform` mapping where the two coincide. The reserved id `cross-surface` is the contract lens between surfaces: it holds findings only, never assessments, and never becomes a matrix column.

**Derived values are never stored.** Severity, priority, domain scores, grades, and the anti-averaging caps are projections in `@arkaik/schema` (`deriveQualityMatrix`), exactly as delivery and backlog are journal projections. A finding stores `impact`, `likelihood`, and `cost`; storing a `severity` beside them is a warning, because it lets the label drift from the numbers behind it.

**Validation is warnings only** (never import-blocking, per the leniency doctrine): an unknown or retired `criterion_id`, a surface absent from the profile, a duplicate score for one cell, an assessment with no evidence, a risk value outside 1-5, a `quality.*` event with no `actor`, a `quality.finding.resolved` or `quality.finding.accepted` for a finding nothing ever opened.

**Publik withholds it by default.** A quality section lists open, unfixed findings with the file paths to reach them, so `POST /api/publik` strips it exactly as it strips the journal, and for a sharper reason. `?include_quality=true` opts in; opting into the journal never implies it.


## Weighing

A project MAY carry a `weighing` section: the weighing layer's own state ([docs/rfcs/weighing.md](../rfcs/weighing.md)) — how much each promise is worth, according to whom, and how sure. It is a top-level section for the reason `quality` is: criteria are library content, not product anatomy, and 30 elements times every acceptance would drown a product graph.

```ts
interface ProjectBundle {
  // ... unchanged
  weighing?: WeighingSection;   // additive; schema_version stays 3
}

interface WeighingSection extends Record<string, unknown> {
  sets?: WeighingCriteriaSet[];          // the project's OWN sets — its positioning. The built-in value set is library content, not stored. Absent = []
  matrices?: WeighingMatrix[];           // the project's own matrices; empty in slice 1 (the built-in `value` matrix is not stored). Absent = []
  assessments?: WeighingAssessment[];    // latest per (matrix × subject × criterion × scorer kind). Absent = []
}

interface WeighingAssessment extends Record<string, unknown> {
  matrix: string;               // "value", or "stakes" for a stake
  subject: string;              // an acceptance id, or a bug / friction / need stake id
  criterion: string;            // an element of value, e.g. "reduces-anxiety"
  level: number;                // -3..+3, whole numbers. 0 = weighed and unrelated. A blank cell is the ABSENCE of the row
  scorer?: { kind: "human" | "agent" | "rule"; id: string; model?: string; on_behalf_of?: string };  // absent on a hand-edited row: it wins no cell, and the validator warns
  confidence: 0 | 1 | 2 | 3;    // guess · inferred · evidenced · verified
  evidence?: string;            // markdown
  refs?: string[];
  basis?: { fingerprint?: string; commit?: string; set_version: string };
  run?: string;
  p_serves?: number;            // 0..1: a probabilistic scorer's certainty that it serves
  p_costs?: number;             // 0..1: the same for costs, asked independently
  ts: string;
}
```

**The built-in library.** `value-contribution` (the 30 elements of value in their four tiers, each with its own ladder describing every level −3..+3 in words) and the `value` matrix (every acceptance against that set) ship in `@arkaik/schema` and are pinned by version, as Kritik's pack is. A project cannot redefine them (`validateBundle` warns). The matrix reads **`value-contribution@2`**, the reach ruler; `@1` (centrality) stays in the library, frozen, so a ref to it still resolves, and every level scored against it reads stale. A positioning that still extends `@1` warns `weighing-positioning-old-ruler`.

**A set declares what it scores.** A criteria set's `subject` stays `"acceptance"`; an optional `stake_species?: ("bug" | "friction" | "need" | "requirement" | "risk" | "defect")[]` says which kinds of stake it may also score. `value-contribution@2` declares `["bug", "friction", "need"]`; `@1` declares none (frozen). `referenceForStakeSpecies` follows those declarations and answers Kritik for a species no set declares. The declaration is not part of the set's version or of any subject's fingerprint, so declaring a species never stales a stored cell. A second built-in matrix, **`stakes`** (every stake of a declared kind, against `value-contribution@2`, no positioning), holds a stake's cells; they are never mixed into the `value` matrix's, and a stake with no `matrix` named is weighed there. A stake has no `metadata.values` claim: it is never seeded and raises no claim flag, and it has no kept share. Its `basis.fingerprint` hashes its title and its `stake_species` (a rerouted stake is another thing to weigh), never its evidence, so merging one more signal into a stake does not stale a score. The planner refuses a stake whose kind the set does not declare (`unknown_subject`, naming Kritik for a requirement, risk or defect); the validator warns on such a row already stored (`weighing-subject-stake-species`).

**Signed, never netted — and measured by reach.** A level says how far into a person's life the promise reaches: +3 life-wide, +2 across the product's domain, +1 within the product, 0 is unrelated (weighed, and found to have nothing to do with it — no row at all means nobody has weighed it yet), −1 a small cost within the product, −2 a loss across the domain, −3 the opposite of the value, life-wide. A promise's *served* (sum of positive levels ÷ 3) and *cost* (sum of |negative levels| ÷ 3) are derived separately and never combined: "serves 1.0 · costs 0.67", never "0.33".

**Who judged.** A human's level beats an agent's, which beats a rule's; the latest wins within a kind. The section keeps one row per cell *per scorer kind*, so both sit side by side. A `rule` is the **seeding rule** — every claimed value in `metadata.values` reads +1, whatever its position, confidence 0, negatives never — and it is computed on read, never stored (a stored `rule` row is a warning). `scorer.on_behalf_of` is optional and says whom the scorer acts for: an opaque user id or handle, never an email, because sidecars are committed to repos. A hosted token write stamps the token owner's id; a writer that does not know stamps nothing.

**Probabilities, sparingly.** An assessment may carry `p_serves` and `p_costs`: a probabilistic scorer's certainty (0 to 1) that the subject serves, and that it costs, the element — certainty, not size. Nothing more of a distribution is stored. A cell whose winner was under 0.9 sure of its own direction, or at least 0.5 sure of the other, is **uncertain** and is read as a range; it changes no sum (`isUncertainCell`). A value off 0..1 warns `weighing-probability-shape` and is ignored.

**Staleness is computed, never stored.** An assessment records what its scorer looked at: `basis.fingerprint` is a hash of the acceptance's title, Gherkin and values (whitespace-normalised) — **not its status**, which is joined at read time — and `basis.set_version` the set's full version. A cell is stale when the fingerprint no longer matches or the set's major moved. Staleness flags a cell; it never changes which scorer wins.

**The positioning is a criteria set.** In slice 1 its id is fixed: `sets` may hold one set with `id: "positioning"`, `role: "positioning"`, `extends: "value-contribution@2"` and `status?: "draft" | "active"` (absent = active). Each criterion is `{ id, weight?, anchors? }`: how much the product stands on the element (absent = 1) and what each level means in the product's own words. A **draft feeds no roll-up**.

**Storage follows Kritik's rule exactly.** In a repository the sidecars under `docs/weighing/` — `sets/<set-id>.json` and `assessments/<matrix-id>.json` (`{ "matrix", "assessments": [] }`) — are canonical, and `arkaik pack` / `arkaik restore` fold them into this key; `docs/arkaik/bundle.json` is never rewritten to carry it. On a hosted project, and in a browser project, an assessment is a journal event (`weighing.assessment.recorded`) and a saved positioning is `weighing.set.saved`; every read folds them over the stored section ([journal.md](journal.md)), latest wins **by time**: an event replaces a stored row (or a saved set, measured against the last event folded for its id) only when its `ts` is at least the row's (`Date.parse`; an unparseable time counts as the oldest), so a section stored after an event was written is not undone by replaying it. An event claiming `scorer.kind: "rule"` is skipped. Only `POST …/weighing/events` stamps a scorer the caller cannot choose: a whole-bundle `PUT` (`arkaik restore`) carries whatever scorers the bundle holds, `human` included. `--no-weighing` opts out of the fold on `pack` and `restore`.

**Import never blocks, and the shapes are looser than Kritik's on purpose.** `QualitySectionSchema` refuses a malformed quality record; `WeighingSectionSchema` does not. A weighing section is filled at scale by agents and scorers, so one bad cell must never block importing a project. **Only the containers are strict: `weighing` must be an object, and each of `sets`, `matrices` and `assessments` — if present — must be an array.** Everything inside parses, whatever it holds:

- an item in a list may be anything (a `null` row, a number) and is skipped by every reader;
- every leaf is accepted as any value: a level of `"2"` or 3.5, a confidence of 4, a scorer that is a string or has no kind or id, a numeric `evidence`, `refs` that is a string, a `set_version` that is a number, a weight that is a string, a scale with no anchors, a status of `"Draft"`, a mistyped `role`;
- the keys a row is addressed by (`matrix`, `subject`, `criterion`, `ts` on an assessment; `id`, `version`, `subject` on a set; `id`, `set`, `subjects` on a matrix) are optional too — a record that lacks them **cannot be addressed**, which means the readers skip it and the validator warns, never that the import is refused;
- values survive a round trip untouched: nothing is coerced, stripped or defaulted.

The validator warns on each of these (`weighing-assessment-shape`, `-assessment-ts`, `-level-range`, `-confidence-range`, `-scorer-missing`, `-evidence-type`, `-refs-type`, `-basis-shape`, `-set-shape`, `-matrix-shape`, `-scale-shape`, `-criterion-shape`, `-section-shape`, …). **A reader goes through `resolveWeighing` (sets and matrices that pass their shape guard) and `readWeighingAssessments` (rows with string keys)** instead of reading the stored lists directly; both skip rather than throw.

**Status.** `status` on a set or matrix is any value in storage. Readers follow one rule: **absent or `"active"` is active, and any other present value — `"draft"`, `"Draft"`, `"archived"`, a non-string — counts as a draft**, so a draft feeds no roll-up even if its status is mistyped (`isActiveWeighingSet`). The validator warns on anything but `draft` and `active` (`weighing-set-status`).

**A positioning may have no `scale`.** It then uses its `extends` ruler's scale (`weighingScaleOf`); every other set needs one. A set needs a string `id` and `version` and a `criteria` array to be used at all.

**A scale is used only when usable** (numeric `min` and `max`, an object `anchors`); otherwise a set is read on its ruler's scale, then on the built-in signed one (`weighingScaleOf`), so `.anchors[...]` is always safe. **What `resolveWeighing` drops is reported:** its `skipped` list names the kind, id, role and stored index of every set or matrix it ignored (malformed, a built-in redefined, a duplicate), so a surface can say so instead of showing nothing.

**"The first wins" is true.** For two sets (or matrices) with one id, the first *well-formed* one wins and the later one is ignored with a `weighing-duplicate-set` (`-matrix`) warning; a malformed earlier entry never shadows a good later one, and is not counted as a duplicate.

**Validation is warnings only** (never import-blocking): an unknown or retired criterion, an unknown matrix or set, a set ref at another major than the set (`weighing-set-ref-major`), a set or matrix too malformed to use (`weighing-set-shape`, `weighing-matrix-shape`), a level off the set's scale, a confidence outside 0–3, a missing scorer, an unknown scorer kind, a stored `rule` row, a subject that is not an acceptance of this bundle (or, on the `stakes` matrix, not a stake of a kind the set declares), a set whose `stake_species` is not an array of stake kinds (`weighing-set-stake-species`), confidence 2–3 with no evidence, two rows for one cell and scorer kind, a score taken against another major of the set, a positioning naming a non-element or a weight at or below 0, a positioning under an id other than `positioning` (or a set called `positioning` with no role), a positioning whose `extends` is missing, unknown or itself a positioning, a `weighing.*` event with no `actor`.

**Publik withholds it by default.** A weighing section holds what a product scores its own promises against its own values, and the costs it has admitted. `POST /api/publik` strips it as it strips the journal and the quality section; `?include_weighing=true` opts in, and opting into either of the others never implies it.

## References

v2 adds typed external references to nodes, under `metadata.refs` (placed in `NodeMetadata` alongside `platformStatuses` and friends):

```ts
interface Ref {
  id: string;                // unique within the node, kebab-case, e.g. "gh-142"
  type: "figma" | "github-issue" | "gitlab-issue" | "linear-issue"
      | "github-pr" | "gitlab-mr" | "url";
  url: string;               // canonical external URL
  title?: string;            // display label
  external_status?: string;  // mirrored external state, verbatim (e.g. "open", "merged", "In Progress")
  status_mapped?: StatusId;  // optional mapping of external_status into the arkaik lifecycle
  platform?: PlatformId;     // optional scoping to one platform variant
  synced_at?: string;        // ISO 8601 — when external_status was last mirrored
}
```

| Rule | Detail |
|---|---|
| Mirroring | `external_status` is a *mirror*, never authoritative. Sync tooling (`arkaik sync`, server-side integrations) updates it and records `ref.status_changed` journal events |
| Mapping | `status_mapped` never overwrites `node.status` automatically; it is advisory display data. Promoting it to the node's status is a deliberate act that produces a normal `node.status_changed` event |
| Promotion policy | A project MAY opt in to automatic promotion by declaring `project.metadata.ref_policy` — a map of ref type → external status → `StatusId` (or `null` for "recognised, moves nothing"). `ref_policy: true` selects the defaults (`github-pr`: open → `development`, merged → `releasing`, closed → nothing). **Absent `ref_policy`, nothing is promoted** — the advisory rule above is unchanged for every bundle that predates this. A promotion is scoped to `ref.platform` when the ref carries one, moving `metadata.platformStatuses[platform]` rather than `node.status`, so shipping on one platform never claims parity across all of them. Archived nodes are never promoted, and neither is a scope that already reads `live` — live is kept, not re-earned (issue #424); a node already at the target is skipped, making re-runs no-ops. Implemented once in `computeRefPromotions` (`@arkaik/schema`) and shared by `arkaik sync --promote` and the hosted GitHub App |
| Multiple scopes per url | A node MAY carry several refs sharing one `url`, each scoped to a different `platform` — one pull request can ship the same acceptance on iOS and Android, and one ref cannot say so. Producers MUST NOT write a **promotable** mix: for one url on one node, a producer that is actively mirroring must leave either exactly one **unscoped** ref or a set of **scoped** ones, because an unscoped ref promotes the base status and would subsume the platform claims sitting beside it. A mix MAY nonetheless exist in a stored bundle, where a producer has stopped mirroring a ref it can no longer justify and left it at its last truthful state rather than deleting it — the hosted GitHub App does exactly this. Such a ref is inert only for as long as its `external_status` maps to nothing under the project's `ref_policy`; consumers MUST NOT assume a mix is unreachable, and a producer that resumes mirroring one MUST first resolve the set back to a homogeneous one. The hosted GitHub App names these refs `gh-pr-<number>` and `gh-pr-<number>-<platform>`, and appends a `-2`, `-3`, … disambiguator when either shape is already taken on that node — ref ids are unique per node, PR numbers are per-repo, and one project may link several repositories, so two different pull requests can both reach `#42`. **The `platform` FIELD is authoritative for scope, never the id**: a ref id is an opaque identifier, consumers MUST NOT parse a platform out of it, and refs written by earlier versions are stored as `gh-pr-<number>` while carrying a `platform` |
| Unknown types | Consumers MUST preserve refs with unrecognized `type` values and SHOULD render them as generic links |

## Asset Values

Anywhere the format carries an asset (today: `metadata.platformScreenshots`, a per-platform map, and `metadata.webFormatScreenshots`, a per-format map for `web`), the value MUST be one of three forms:

| Form | Detection | Where the bytes live | Intended mode |
|---|---|---|---|
| Relative path | No URI scheme, no leading `/` | Resolved against the bundle file's directory (e.g. `assets/web/home.png` next to `docs/arkaik/bundle.json`) | Kommit (repo-hosted) |
| Absolute URL | `https://` | Figma, the arkaik bucket (private: the URL is the deployment's authenticated asset route, [services.md](services.md) § Hosted assets), user-owned Supabase bucket | Hosted modes |
| Data URI | `data:` | Inline in the bundle | Lokal / legacy only — discouraged; subject to import size caps |

Consumers that cannot resolve a form (the hosted app receiving a relative path, for instance) MUST degrade to a placeholder, never fail the import. `arkaik pack` converts between forms (inline or upload) when producing a self-contained interchange file. Journal events MUST NOT embed asset payloads.

**Size-bomb guidance:** a `data:` value SHOULD stay under 2MB decoded — the same cap the app's own screenshot upload enforces. `validateBundle()` (`@arkaik/schema`) emits a `screenshot-data-uri-size` **warning** (never an error) above that threshold, for a format shot as for a platform shot: data URIs are a legitimate legacy form and MUST NOT be rejected on size alone, only flagged so producers can migrate to a hosted or relative-path form.

**Provenance.** `metadata.platformScreenshotMeta[platform]` records how the current slot value got there — `ts`, `source` (`ci` | `manual`), `form`, `commit?`, `order?` — and `ci_order`, the highest CI `order` ever accepted for the slot, which survives a manual shot and a removal (a slot that was removed keeps `{ ci_order }` alone). It is written only by the `record_screenshot` / `remove_screenshot` mutation ops; a producer that patches `platformScreenshots` through `update_node` leaves it stale, and `validateBundle()` warns `screenshot-untracked` when the slot disagrees with the journal.

**Format shots.** A `web` shot with a format lives beside the platform maps, never inside them: `metadata.webFormatScreenshots[format]`, with its provenance in `metadata.webFormatScreenshotMeta[format]` (the same fields, and its own `ci_order` watermark). `platformScreenshots.web` keeps its meaning: the web shot **with no format**. It is never a copy of a format shot, so there is nothing to keep in sync, and a plain `web` slot and a format slot share no value, provenance or watermark. Both new fields are optional, so there is no `schema_version` bump. In a product that declares formats, a leftover unformatted shot is *unfiled*: it stays where it is and fills no format.

`record_screenshot` and `remove_screenshot` take an optional `format`; absent means the platform slot, as before. Every door passes it through: the screenshots door (an entry's `format`), `arkaik shot` (`--format`, or a manifest entry's `format`), and the MCP `record_screenshot` / `remove_screenshot` tools (`format`). A `format` on a platform other than `web`, or one that is no known format, is refused with `format_not_applicable`. The doors check the shape first, so an unknown id never reaches an op from the screenshots door (a 400), `arkaik shot` (exit 1) or an MCP tool (a tool error). A format outside the product's `web_formats` is accepted, and earns the `screenshot-format-not-in-menu` warning above. `screenshot-untracked` is judged per slot, formats included, and its path names the field: `metadata.webFormatScreenshots.mobile`. How events name a slot is in [journal.md](journal.md) § Event Vocabulary.

### Acceptance Nodes

An `acceptance` node (id prefix `AC-`) is a testable promise: `title` is the
What, `metadata.gherkin` holds exactly one Given/When/Then scenario (the How),
`metadata.values` holds 1..n elements of the core value enum (the Why — Bain
B2C pyramid, see the generated JSON Schema `Value` enum). Per-platform status
uses the same `metadata.platformStatuses` mechanic as views; `platforms` lists
the platforms where the behavior is expected ("availability").

`covers` edges (acceptance → view | flow) anchor the promise to surfaces. Zero
covers edges is legal, and it is **intake**, not "applies everywhere": an idea
filed before the flows and views exist, carrying `metadata.product` from day one
and waiting to be decomposed (§ Products). It is anchorless, and the app calls
it that. Stored per-platform status
lives on acceptances; covered views compute theirs (validator: missing
`gherkin`/`values` on an acceptance are warnings; unknown value ids are errors;
`gherkin`/`values` on other species are warnings).

### Decision Nodes

A `decision` node (id prefix `DEC-`) is an ADR-style record: `title` +
`description` hold the Decision/What, `metadata.context` (markdown) holds the
Context/Why, `metadata.consequences` (markdown) holds the Consequences/How.
Four metadata fields are meaningful on decision nodes only:

```ts
interface NodeMetadata {
  // ... unchanged fields
  decision_status?: DecisionStatus;  // decision nodes only — see below
  context?: string;                  // decision nodes only — markdown, the Why
  consequences?: string;             // decision nodes only — markdown, the How
  decided_at?: string;               // decision nodes only — ISO 8601 date
}
```

`decided_at` is optional and exists for historical backfill: a bulk-imported
`node.created` journal event carries the backfill run's timestamp, not the
day the decision was actually made, so `decided_at` is the only place the
real date lives.

`metadata.decision_status` is its own enum, distinct from the node lifecycle
`status` (the `metadata.platformStatuses` precedent, not a species-specific
`status` vocabulary):

```ts
type DecisionStatus =
  | "proposed" | "approved" | "enacted"
  | "rejected" | "deprecated" | "superseded";  // last three are terminal
```

The node's global `status` is kept in sync at write time via
`lifecycleStatusForDecision` (`@arkaik/schema`), so every status-driven
surface keeps working without branching by species:

| `decision_status` | Synced `status` |
|---|---|
| `proposed` | `discovery` |
| `approved` | `backlog` |
| `enacted` | `live` |
| `rejected` / `deprecated` / `superseded` | `archived` |

`validateBundle()` cross-checks the mapping as a **warning**
(`decision-lifecycle-mismatch`), never an error — a hand-edited bundle must
not brick on a stale sync. `decision_status` present on a non-`decision` node
is also a warning (`decision-status-wrong-species`); an unknown
`decision_status` value is rejected at the schema-parse boundary, same
posture as an unknown lifecycle status.

Three edge types run out of a decision (and only a decision):

| Edge type | Legal pairs | Meaning |
|---|---|---|
| `supersedes` | `decision → decision` | Source replaces target; recording it also moves the target to `decision_status: superseded` |
| `generates` | `decision → acceptance \| option` | The decision produced this testable promise, or selected this option |
| `impacts` | `decision → flow \| view \| data-model \| api-endpoint \| stake` | The decision affects this existing node (or spawned it), or settles this stake |

`generates` and `impacts` stay disjoint **by pair**: no pair is admitted by
both, so an acceptance is *generated* by a decision, never merely *impacted*,
and an option is *generated*, never impacted. What a decision edge means now
depends on its target species, not on the edge type alone, so consumers MUST
read both endpoints and MUST NOT infer an edge's meaning from its type.

Decisions legitimately carry an empty `platforms` array — they are
platform-agnostic records, not something that ships. `platforms-non-empty`
exempts the `decision` species for exactly this reason, the same way the
Products section's rules gate on species.

#### Evaluation: a reference declares its species

A stake carries no score of its own. The **reference** that reads it is chosen by
its species, and a reference *declares* the species it reads:

| Stake species | Read against | How |
|---|---|---|
| bug, friction, need | the value pyramid, `value-contribution@2` | assessments in the weighing section ([Weighing](#weighing)), plus `felt`, `matters` and `frequency` on the node |
| requirement, risk, defect | Kritik criteria | the criterion in `catalog`; its criticality is **read** (`kritikCriticality`), never copied onto the stake |

`felt` is how the person feels it: `expected` (a must-be; a bug is always this),
`wanted` (a performance) or `delight` (an attractive). `matters` is how much
addressing it matters, 4 (most) to 1, worded per felt kind (for example,
expected: 4 deal-breaker, 3 clearly annoying, 2 mildly annoying, 1 barely
noticed). `frequency` is how often the situation comes up. They apply to the
user-facing species only; an unknown value of any of the three is rejected at the
schema-parse boundary, as an unknown `stake_species` is. Mattering is a separate
scale from a pyramid level and from a Kritik criticality: **nothing sums or ranks
across them**, and `frequency` is shown, not sorted by.

A requirement, risk or defect has no assessment. Its criticality is the
criterion's `default_impact` (1 to 5) and `weight` (1 to 3), and the severity of
the finding that raised it when one did; a project whose Kritik library lacks the
criterion — or whose library was only rebuilt from assessment ids, so it has no
impacts and no real weights — reads "unknown" (no `impact`, no `weight`), never a
made-up number; a finding's own severity still stands, since it is the finding's.
A Kritik criterion id is never
written into the weighing section.

**All of the above is additive: no `schema_version` bump.** Every field is
optional metadata, every enum member and edge type is new vocabulary, and the
one new journal event (`decision.status_changed`, [journal.md](journal.md) §
Event Vocabulary) follows the forward-compatibility rule in the Event
Envelope — this is the same posture as the Products addition earlier in this
document. Old bundles parse unchanged; a bundle with no `decision` nodes
renders empty states.

### Stake Nodes

A `stake` node (id prefix `STK-`) is something that matters about the product: a
bug, a friction, a need, a requirement, a risk or a defect
([rfcs/stake-architecture.md](../rfcs/stake-architecture.md); the model is
[graph-model.md § Stakes](../graph-model.md)). `title` + `description` say what
it is. These metadata fields are meaningful on stake nodes only:

```ts
interface NodeMetadata {
  // ... unchanged fields
  stake_species?: "bug" | "friction" | "need" | "requirement" | "risk" | "defect";
  provenance?: "observed" | "anticipated";   // absent reads as observed
  catalog?: { source: "kritik" | "values"; id: string };
  evidence?: { event_id?: string; quote?: string; voice?: "person" | "maintainer" | "agent"; date?: string }[];
  // Bug, friction and need only (see Evaluation below):
  felt?: "expected" | "wanted" | "delight";
  matters?: 1 | 2 | 3 | 4;
  frequency?: "rare" | "some" | "often";
  // The two stored inputs of the proof (rfcs/stake-architecture.md § 14):
  reverify_every_days?: number;        // the verified half expires this many days after the latest check
  verified_criterion_version?: number; // requirement, risk, defect: the Kritik criterion version last verified against
}
```

`reverify_every_days` is a positive number of days and any species may carry it.
`verified_criterion_version` is a positive integer, written by the agent or the
MCP tool and never by hand in the editor. It is meaningful only on a quality
species linked to a Kritik criterion: `stakeMetadataWith` drops it when the
species or the link stops fitting. An absent value means the stake was never
verified against a version, and is not read as stale on that axis.

`catalog` stores only an id: a Kritik criterion id (`SAF-01`) for a requirement,
risk or defect, a value id (`reduces-anxiety`) for a bug, friction or need.
Nothing else is copied from the catalog. An unknown `stake_species`, `provenance`
or `catalog.source` is rejected at the schema-parse boundary, the same posture as
an unknown `decision_status`.

`evidence[]` is the durable half of the link from a stake back to the signals
behind it: one entry per signal, written when a `request.filed` is qualified into
the stake. `event_id` names the journal event, `quote` is the line that matters
exactly as voiced, `voice` says who voiced it, `date` when. Every field is
optional. A signal that a stake cites is closed in the backlog, and appears on
the stake's timeline ([journal.md § Signals](journal.md#signals)). An unknown
`voice` is rejected at the schema-parse boundary.

The node's own `status` is the stored lifecycle, limited to `idea`, `discovery`
and `archived`; every other state of a stake is derived and never stored.

One edge type is stake-only:

| Edge type | Legal pairs | Meaning |
|---|---|---|
| `concerns` | `stake → flow \| view \| data-model \| api-endpoint` | The part of the product's anatomy the stake is about |

`concerns` does not admit an `acceptance` or a `decision` target, and `impacts`
stays decision-only.

Stakes legitimately carry an empty `platforms` array, so `platforms-non-empty`
exempts the `stake` species as it exempts `decision`. They store no product and
show under every product scope.

`validateBundle()` reports the stake rules as **warnings** only, so a
hand-edited bundle never bricks:

| Rule | Raised when |
|---|---|
| `stake-species-missing` | a stake has no `stake_species` |
| `stake-species-wrong-species` | `stake_species`, `provenance`, `catalog`, `evidence`, `felt`, `matters`, `frequency`, `reverify_every_days` or `verified_criterion_version` sits on a node that is not a stake |
| `stake-lifecycle` | a stake's `status` is outside idea, discovery, archived |
| `stake-anticipated-species` | an anticipated stake is a bug or a friction |
| `stake-catalog-mismatch` | a requirement, risk or defect links to `values`, or a bug, friction or need links to `kritik` |
| `stake-catalog-unknown-value` | a `values` link names an id outside the value pyramid |
| `stake-unanchored` | a stake has no outgoing `concerns` edge |
| `stake-bug-felt` | a bug's `felt` is not `expected` |
| `stake-evaluation-quality-species` | `felt`, `matters` or `frequency` sits on a requirement, risk or defect |
| `stake-reverify-invalid` | `reverify_every_days` is not a positive number |
| `stake-criterion-version-invalid` | `verified_criterion_version` is not a positive integer |
| `stake-criterion-version-unlinked` | `verified_criterion_version` is set on a stake with no Kritik catalog link |

**All of the above is additive: no `schema_version` bump.** Every field is
optional metadata and the species and edge type are new vocabulary. Old bundles
parse unchanged; a bundle with no `stake` nodes renders empty states.

### Option Nodes

An `option` node (id prefix `OPT-`) is one way to address a stake
([rfcs/stake-architecture.md](../rfcs/stake-architecture.md); the model is
[graph-model.md § Options](../graph-model.md)). `title` + `description` say what
it is and what effect it is expected to have. These metadata fields are
meaningful on one species each:

```ts
interface NodeMetadata {
  // ... unchanged fields
  suggested_by?: string;                                      // option: the id of the request.filed event that seeded it
  closed_options?: { option_id: string; reason: string }[];   // decision: the options that lost, and why
}
```

A `closed_options` entry without an `option_id` or a `reason` is rejected at the
schema-parse boundary. The node's own `status` is the stored lifecycle, limited
to `idea`, `discovery` and `archived`; selected, closed and open are read from
the decision and never stored. An option's **answer type** (fix, enhancement,
feature, diligence, mitigation or resolution) is read from the kind of stake it
addresses and is never stored.

One edge type is new:

| Edge type | Legal pairs | Meaning |
|---|---|---|
| `addresses` | `option → stake`, `acceptance → stake`, `acceptance → option` | What answers a stake: an option names the stake it addresses; an acceptance names the stake it settles, or the option it carries out |

`generates` and `impacts` are widened as the decision section above says.

Options legitimately carry an empty `platforms` array, so `platforms-non-empty`
exempts the `option` species as it exempts `decision` and `stake`. They store
no product and show under every product scope.

`validateBundle()` reports the option rules as **warnings** only:

| Rule | Raised when |
|---|---|
| `option-lifecycle` | an option's `status` is outside idea, discovery, archived |
| `option-unaddressed` | an option has no outgoing `addresses` edge to a stake |
| `option-mixed-answer-types` | an option addresses stakes of two answer types |
| `option-field-wrong-species` | `suggested_by` sits on a node that is not an option, or `closed_options` on one that is not a decision |
| `option-suggested-by-dangling` | a non-empty journal holds no event with an option's `suggested_by` id |
| `decision-multiple-stakes` | a decision `impacts` more than one stake |
| `decision-multiple-options` | a decision `generates` more than one option |
| `decision-option-not-addressing` | a decision generates an option that addresses none of the stakes it impacts |
| `stake-multiple-decisions` | a stake is impacted by more than one approved or enacted decision |
| `decision-closed-option-unknown` | a `closed_options` entry names no option |

**Reading the decision.** The outcome is derived and never stored on the
option. A decision *settles* a stake when its `decision_status` is `approved` or
`enacted` and it has an `impacts` edge to the stake. The stake's *answer* is the
option that decision `generates`. An option is `selected` for a stake when the
settling decision generates it, `closed` when it generates another option (the
reason is the matching `closed_options` entry, if any) and `open` otherwise; a
proposed, rejected, deprecated or superseded decision settles nothing, so the
options reopen. With two settling decisions the reader takes the latest
`decided_at`, then the highest id. An acceptance reads as a *promise* when a
settling decision generates it directly or through an option it addresses, or
when it already resolves to `live` on a platform it applies to (never while
archived); an acceptance at `idea` or `discovery` that is not a promise is a
*candidate*. Writers that record a decision (the MCP tool `decide_option`) create
it at `approved` (stored `backlog`) or `enacted` (stored `live`) with
`platforms: []`, and supersede an earlier settling decision with an `update_node`
to `superseded` (stored `archived`) and a `supersedes` edge.

**This is one release, not an additive field.** The two optional metadata
fields are additive and need no `schema_version` bump, but the species `option`
and the edge type `addresses` are new vocabulary that an older validator
rejects. Old bundles parse unchanged; a bundle with no `option` nodes renders
empty states.

### Stake proof

A stake's **state** and **proof** are derived and never stored. They are read by
`deriveStakeProof` (`packages/schema/src/stake-proof.ts`, pure and zod-free) from
the nodes, the edges, journal events, the `quality` and `weighing` sections and
the Kritik library, with the clock as an argument. Nothing here adds a field to a
bundle beyond the two optional stake fields above, so there is no
`schema_version` bump.

**The reading.** For each stake the reader returns the state (`null` for an
archived stake), the answer (the decision and the option it chose), the
definition of done, the delivery the kind needs, one cell per platform concerned
(`{ platform, verified, delivered, stale, checked_at? }`) and the reasons in
words.

| Kind | Verified | Delivered | Definition of done |
|---|---|---|---|
| bug, friction, need | required | required | the non-archived acceptances that address the answer option, plus any that address the stake directly and read as promises |
| defect | required | optional | the same |
| risk | required | not required | the same |
| requirement | required | optional | its Kritik criterion (`metadata.catalog`), so no acceptance id |

**Per platform.** The platforms concerned are the union of the definition of
done's acceptances' platforms, read through the active product's menu (an
acceptance that belongs to a product reads through that product). *Verified* on a
platform means every definition-of-done acceptance that applies there resolves to
`releasing` or `live` and none is archived; *delivered* means every one resolves
to `live`. A requirement, or a definition of done that resolves no platform, has
one platform-less cell.

**A requirement's Kritik pass.** Verified means no open finding of the stake's
criterion whose `node_ids` meet the stake's `concerns` anchors, and at least one
score of the criterion dated after the stake was raised, with the latest such
score on every surface at or above level 3. A finding's status is the stored
section's when the section holds it, else the journal replay's (opened, then
resolved or accepted). Scores come from the section's assessments and from
`quality.assessment.scored` events. The raised date is the stake's `node.created`
event, else its earliest `evidence[].date`, else unknown (then every score counts).

**Staleness.** With `reverify_every_days` set, a verified cell is stale when its
latest check is older than the interval at `now`, or has no dated check. The
latest check is the latest `node.status_changed` into `releasing` or `live` for
each acceptance on that platform (an event that names no platform counts for a
platform with no status entry of its own), and the cell takes the oldest of them;
for a requirement it is the latest score or finding closure on the criterion. A
requirement is also stale when the library's version of the criterion is newer
than `verified_criterion_version`; an absent stored version, or a library that does
not carry the criterion, is not stale on that axis.

**The ladder**, top rule first, on a stake that is not archived:

| State | True when |
|---|---|
| `addressed` | an answer or a promise exists, and every required half holds on every cell |
| `verified-not-delivered` | delivery is required, it holds on no cell, and verification holds on every cell |
| `partly-addressed` | some required half holds on some cell that is not stale (a requirement's delivery counts when it is read separately) |
| `promised` | a settling decision's answer has a definition of done, or a promise addresses the stake directly. A stale verification lands here, whatever was delivered |
| `considered` | an option or a candidate acceptance addresses it; or, for a bug, friction or need, a weighing assessment of the stake or a `matters` score; or, for a requirement, risk or defect, a Kritik catalog link |
| `raised` | otherwise |

The reader is lenient and total: an unknown value, a malformed event or an
unparseable date degrades to "not known" and never throws. The journal event
types it reads are `PROOF_EVENT_TYPES` (`node.created`, `node.status_changed`,
`decision.status_changed`, the three `quality.finding.*` types and
`quality.assessment.scored`). The MCP tool `stake_proof` and the stake editor
both call it.

## Identifier Conventions

IDs are deterministic and human-readable. This subsumes and canonicalizes the rules in `docs/arkaik-skill/references/schema.md`.

| Entity | Convention | Example |
|---|---|---|
| Flow | `F-` + kebab-case of title | `F-onboarding` |
| View | `V-` + kebab-case of title | `V-set-intensity` |
| Data model | `DM-` + kebab-case of title | `DM-bounce` |
| API endpoint | `API-` + kebab-case of title | `API-create-bounce` |
| Acceptance | `AC-` + kebab-case of title | `AC-pebble-draw-in-animation` |
| Decision | `DEC-` + kebab-case of title | `DEC-adopt-glyph-wobble` |
| Stake | `STK-` + kebab-case of title | `STK-pebble-reveal-too-slow` |
| Edge | `e-{source_id}-{target_id}` | `e-V-home-API-list-bounces` |
| Ref | free kebab-case, unique per node | `gh-142` |
| Journal event | ULID | `01J9ZK4E4NVQ9K4YB2Q6WPXC1T` |

| Rule | Detail |
|---|---|
| Collisions | When two titles kebab-case identically, disambiguate deterministically with a short semantic suffix or `-2`, `-3` counters. The known real-world case: conceptual model *Bounce* (`DM-bounce`) vs physical table *bounces* — both must never resolve to the same ID (a duplicate node ID breaks the graph render; the import guard must reject it) |
| Renames | Changing a title does not require changing the ID. Changing an ID requires repointing every edge endpoint, the edge IDs themselves, playlist references, and `root_node_id` in the same change |
| App divergence (defect) | The app currently violates these conventions: `lib/utils/id.ts` generates random UUID suffixes for nodes, and canvas-created edges use raw `crypto.randomUUID()`. Any repo bundle round-tripped through the app comes back non-conformant. Roadmap Phase 3 adopts deterministic IDs in the app |

## Canonical Serialization

So that bundles diff and merge cleanly in git, writers SHOULD emit canonical form; `arkaik validate --fix-format` (toolchain) normalizes it:

- UTF-8, LF line endings, 2-space indentation, trailing newline
- Top-level key order: `schema_version`, `project`, `nodes`, `edges`, `journal`
- `nodes` and `edges` sorted by `id` (codepoint ascending)
- Object keys in the field order defined by the schema

Canonical form localizes concurrent edits to the same region only when they genuinely touch the same entity. It does not make snapshot merges conflict-free — concurrent edits to the same node still conflict, by design (see the authority model in [journal.md](journal.md)).

## Conformance Levels

| Level | Requirements |
|---|---|
| **0 — Static snapshot** | Valid `project`/`nodes`/`edges`; all v1 semantic rules (unique IDs, valid references, playlist coherence, no flow cycles) |
| **1 — Versioned snapshot** | Level 0 + `schema_version` present + optional `project.version` |
| **2 — Snapshot + journal** | Level 1 + a journal ([journal.md](journal.md)) whose latest state agrees with the snapshot under the cross-check rules |

Every consumer MUST accept all three levels. Producers choose the level that fits their workflow.
