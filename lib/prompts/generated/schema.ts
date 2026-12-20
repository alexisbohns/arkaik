// GENERATED FILE — DO NOT EDIT BY HAND.
// Built from packages/schema/src via `npm run generate`
// (docs/spec/toolchain.md § @arkaik/schema).

export const SPECIES_IDS = ["flow", "view", "data-model", "api-endpoint", "acceptance", "decision", "stake", "option"] as const;
export const STATUS_IDS = ["idea", "discovery", "backlog", "development", "releasing", "live", "archived"] as const;
export const PLATFORM_IDS = ["web", "ios", "android"] as const;
export const EDGE_TYPE_IDS = ["composes", "calls", "displays", "queries", "covers", "supersedes", "generates", "impacts", "concerns", "addresses"] as const;

export const SPECIES_PREFIXES: Record<(typeof SPECIES_IDS)[number], string> = {
  "flow": "F-",
  "view": "V-",
  "data-model": "DM-",
  "api-endpoint": "API-",
  "acceptance": "AC-",
  "decision": "DEC-",
  "stake": "STK-",
  "option": "OPT-",
};

export const SCHEMA_BLOCK = `## TypeScript Types (ProjectBundle Schema)

\`\`\`typescript
type SpeciesId = "flow" | "view" | "data-model" | "api-endpoint" | "acceptance" | "decision" | "stake" | "option";
type StatusId = "idea" | "discovery" | "backlog" | "development" | "releasing" | "live" | "archived";
type PlatformId = "web" | "ios" | "android";
type FormatId = "mobile" | "desktop";
type EdgeTypeId = "composes" | "calls" | "displays" | "queries" | "covers" | "supersedes" | "generates" | "impacts" | "concerns" | "addresses";

type PlaylistEntry =
  | { type: "view"; view_id: string }
  | { type: "flow"; flow_id: string }
  | { type: "condition"; label: string; if_true: PlaylistEntry[]; if_false: PlaylistEntry[] }
  | { type: "junction"; label: string; cases: JunctionCase[] };

interface JunctionCase {
  label: string;
  entries: PlaylistEntry[];
}

interface FlowPlaylist {
  entries: PlaylistEntry[];
}

type PlatformNotesMap = Partial<Record<PlatformId, string>>;
type PlatformStatusMap = Partial<Record<PlatformId, StatusId>>;
type PlatformScreenshotsMap = Partial<Record<PlatformId, string>>;

interface PlatformScreenshotMeta {
  ts?: string;
  source?: ScreenshotSource;
  form?: ScreenshotForm;
  commit?: string;
  order?: number;
  ci_order?: number;
}

type PlatformScreenshotMetaMap = Partial<Record<PlatformId, PlatformScreenshotMeta>>;
type WebFormatScreenshotsMap = Partial<Record<FormatId, string>>;
type WebFormatScreenshotMetaMap = Partial<Record<FormatId, PlatformScreenshotMeta>>;

type RefType =
  | "figma"
  | "github-issue"
  | "gitlab-issue"
  | "linear-issue"
  | "github-pr"
  | "gitlab-mr"
  | "url";

interface Ref {
  /** Unique within the node, kebab-case (e.g. "gh-142"). */
  id: string;
  /** One of {@link RefType}; unrecognized values are preserved and render as generic links. */
  type: RefType | (string & {});
  /** Canonical external URL. */
  url: string;
  /** Display label. */
  title?: string;
  /** Mirrored external state, verbatim (e.g. "open", "merged", "In Progress"). */
  external_status?: string;
  /** Optional mapping of external_status into the arkaik lifecycle. Advisory display data — never mutates node.status. */
  status_mapped?: StatusId;
  /** Optional scoping to one platform variant. */
  platform?: PlatformId;
  /** ISO 8601 — when external_status was last mirrored. */
  synced_at?: string;
}

interface NodeMetadata extends Record<string, unknown> {
  stage?: string;
  /** Non-empty = the node is blocked at its current status. A node id (rendered as a link) or free text. */
  blocked_by?: string;
  playlist?: FlowPlaylist;
  platformNotes?: PlatformNotesMap;
  platformStatuses?: PlatformStatusMap;
  platformScreenshots?: PlatformScreenshotsMap;
  /** Provenance of each current screenshot plus the CI order watermark; written by the screenshot ops only. */
  platformScreenshotMeta?: PlatformScreenshotMetaMap;
  /** The \`web\` platform's screenshots per format, beside (never inside) \`platformScreenshots\`. */
  webFormatScreenshots?: WebFormatScreenshotsMap;
  /** Provenance of each current format screenshot, with its CI order watermark. */
  webFormatScreenshotMeta?: WebFormatScreenshotMetaMap;
  refs?: Ref[];
  /** Acceptance nodes: one Given/When/Then scenario — the How (spec §3.1). */
  gherkin?: string;
  /** Acceptance nodes: value elements served — the Why (spec §3.2). */
  values?: ValueId[];
  /** Product membership; meaningful on flow, view, and acceptance only. */
  product?: string;
  /** Decision nodes: the decision's own status (spec §2). Not a lifecycle status. */
  decision_status?: DecisionStatusId;
  /** Decision nodes: Context — the Why (markdown). */
  context?: string;
  /** Decision nodes: Consequences — the How (markdown). */
  consequences?: string;
  /** Decision nodes: ISO 8601 date the decision was actually made (backfill-friendly; node.created events carry the write date, not this). */
  decided_at?: string;
  /** Stake nodes: the kind of stake (RFC § 3). */
  stake_species?: StakeSpeciesId;
  /** Stake nodes: observed (default when absent) or anticipated. */
  provenance?: StakeProvenanceId;
  /** Stake nodes: a link into a catalog; only the id is stored, nothing is copied. */
  catalog?: { source: StakeCatalogSource; id: string };
  /** Stake nodes: the signals behind the stake (written at qualification); the durable half of the signal ↔ stake link. */
  evidence?: StakeEvidence[];
  /** Bug, friction and need stakes: how the person feels it (a bug is always expected). */
  felt?: StakeFelt;
  /** Bug, friction and need stakes: how much addressing it matters, 4 (most) to 1. */
  matters?: StakeMatters;
  /** Bug, friction and need stakes: how often the situation comes up. */
  frequency?: StakeFrequency;
  /** Stake nodes: the verified half expires this many days after the latest check. A positive number. */
  reverify_every_days?: number;
  /** Requirement, risk and defect stakes linked to a Kritik criterion: the criterion version last verified against. An integer from 1. */
  verified_criterion_version?: number;
  /** Option nodes: the id of the request.filed journal event that seeded the option. */
  suggested_by?: string;
  /** Decision nodes: the options that lost, each with the reason it lost. */
  closed_options?: { option_id: string; reason: string }[];
}

interface Node {
  id: string;
  project_id: string;
  species: SpeciesId;
  title: string;
  description?: string;
  status: StatusId;
  platforms: PlatformId[];
  metadata?: NodeMetadata;
}

interface Edge {
  id: string;
  project_id: string;
  source_id: string;
  target_id: string;
  edge_type: EdgeTypeId;
  metadata?: Record<string, unknown>;
}

type MapKind = "journey" | "system" | "screens";

interface MapLayoutHints extends Record<string, unknown> {
  direction?: "DOWN" | "RIGHT" | (string & {});
  /**
   * Canvas layout algorithm: \`"organic"\` (force-directed with overlap
   * removal) or \`"layered"\` (hierarchical tiers). Renderers fall back to the
   * kind's default for unknown values (docs/spec/maps.md § MapDefinition).
   */
  algorithm?: "layered" | "organic" | (string & {});
}

type MapFlowPlatformsMode = "rings" | "bars";

type MapViewPlatformsMode = "chips" | "rows";

interface MapDisplayOptions extends Record<string, unknown> {
  /** Screenshot (or cover) art on view cards. */
  images?: boolean;
  /** A flow card's platform delivery: the Pyramid's rings, or stacked bars. */
  flow_platforms?: MapFlowPlatformsMode | (string & {});
  /** A view card's platform availability: circular chips, or labelled rows. */
  view_platforms?: MapViewPlatformsMode | (string & {});
  /** What a minimap node's fill encodes: its status, or its species. */
  minimap_color?: MapMinimapColorMode | (string & {});
}

interface MapDefinition extends Record<string, unknown> {
  /** Kebab-case, unique within the project; built-in ids are reserved. */
  id: string;
  title: string;
  description?: string;
  /** Selects the renderer and the selection defaults below. */
  kind: MapKind | (string & {});
  /** Node filter; defaults by kind (docs/spec/maps.md § MapDefinition). */
  species?: (SpeciesId | (string & {}))[];
  /** Edge filter; defaults by kind. */
  edge_types?: (EdgeTypeId | (string & {}))[];
  /** Scope anchor; the journey renderer falls back to \`project.root_node_id\`. */
  root_node_id?: string;
  /** Product scope; absent = every product (docs/spec/bundle-format.md § Products). */
  product?: string;
  /** Traversal bound from the root; absent = unbounded. */
  depth?: number;
  layout?: MapLayoutHints;
  /** Card rendering; the human twin is \`project.metadata.map_display[id]\`. */
  display?: MapDisplayOptions;
}

interface ProductDefinition extends Record<string, unknown> {
  /** Kebab-case, unique within the project. */
  id: string;
  title: string;
  description?: string;
  platforms: PlatformId[];
  /**
   * The screen formats \`web\` screenshots can take, a menu like \`platforms\`.
   * Meaningful only when \`platforms\` has \`web\`; absent or empty means a single
   * \`web\` screenshot slot, exactly as before formats existed.
   */
  web_formats?: FormatId[];
  /** This product's journey anchor; generalizes \`project.root_node_id\`. */
  root_node_id?: string;
}

interface ProjectMetadata extends Record<string, unknown> {
  /**
   * @deprecated Superseded by the per-map \`map_display\` below. Still parsed,
   * validated, and round-tripped; no renderer reads it.
   */
  view_card_variant?: "compact" | "large";
  maps?: MapDefinition[];
  /** Per-map display overrides keyed by map id — built-ins included. */
  map_display?: Record<string, MapDisplayOptions>;
  products?: ProductDefinition[];
  /** Federation (pollen) settings for hosted serving; \`plant\` is the ariko plant slug this project anchors to. */
  pollen?: { plant?: string } & Record<string, unknown>;
}

interface Project {
  id: string;
  title: string;
  description?: string;
  /** v2: current version label, free-form (semver recommended, not required), e.g. "1.4.0" or "2026-07". Version history lives in the journal. */
  version?: string;
  /** Optional node id used as the primary canvas anchor/root. */
  root_node_id?: string;
  /** Optional project-level UI settings and preferences. */
  metadata?: ProjectMetadata;
  /** ISO 8601 timestamp, e.g. "2024-01-01T00:00:00.000Z" */
  created_at: string;
  /** ISO 8601 timestamp, e.g. "2024-01-01T00:00:00.000Z" */
  updated_at: string;
  /** ISO 8601 timestamp when archived; null/undefined means active. */
  archived_at?: string | null;
}

interface JournalEvent extends Record<string, unknown> {
  /** ULID — sortable, collision-free without coordination. */
  id: string;
  /** ISO 8601 timestamp. */
  ts: string;
  /** Who/what wrote it: "alexis", "claude-code", "arkaik-sync", "arkaik-ci". */
  actor?: string;
  /** Event type — the v1 vocabulary, or an unknown forward-compatible value. */
  type: string;
  /** Reserved per-event payload version, for the day a payload shape changes. */
  v?: number;
}

interface NodeCreatedEvent extends JournalEvent {
  type: "node.created";
  node_id: string;
  species: SpeciesId;
  title: string;
}

interface NodeUpdatedEvent extends JournalEvent {
  type: "node.updated";
  node_id: string;
  fields: string[];
  from?: unknown;
  to?: unknown;
}

interface NodeStatusChangedEvent extends JournalEvent {
  type: "node.status_changed";
  node_id: string;
  from: StatusId;
  to: StatusId;
  platform?: PlatformId;
  /**
   * Free-form evidence for the move — the deployment URL, the store build
   * number. Written by the hosted \`release:append\` door, the one writer that
   * always knows it; edits through the mutations route never carry it.
   */
  detail?: string;
}

interface NodeDeletedEvent extends JournalEvent {
  type: "node.deleted";
  node_id: string;
}

interface EdgeAddedEvent extends JournalEvent {
  type: "edge.added";
  edge_id: string;
  source_id: string;
  target_id: string;
  edge_type: EdgeTypeId;
}

interface EdgeRemovedEvent extends JournalEvent {
  type: "edge.removed";
  edge_id: string;
}

interface ReleaseTaggedEvent extends JournalEvent {
  type: "release.tagged";
  version: string;
  notes?: string;
  platform?: PlatformId;
}

interface IdeaProposedEvent extends JournalEvent {
  type: "idea.proposed";
  title: string;
  description?: string;
  node_id?: string;
}

interface RequestFiledEvent extends JournalEvent {
  type: "request.filed";
  title: string;
  description?: string;
  /** The source's own name, a free string ("user", "beta-feedback"). Never retyped. */
  source?: string;
  node_id?: string;
  /** What sort of source: see {@link SIGNAL_SOURCE_KINDS}. Absent on a legacy request. */
  source_kind?: SignalSourceKind;
  /** The input exactly as voiced, never edited. */
  verbatim?: string;
  /** Seen in the world, or reasoned about ahead of it. Absent reads as observed. */
  provenance?: StakeProvenanceId;
  /** Stakes known at filing time. The durable link is the stake's \`metadata.evidence[]\`. */
  stake_ids?: string[];
  /** \`source_kind: "audit-finding"\`: the Kritik finding. Never put an \`F-…\` id in \`node_id\` or \`stake_ids\` (it reads like a flow id). */
  finding_id?: string;
  /** \`source_kind: "audit-finding"\`: the criterion the finding was raised against. */
  criterion_id?: string;
  url?: string;
}

interface RefAddedEvent extends JournalEvent {
  type: "ref.added";
  node_id: string;
  ref_id: string;
  ref_type: string;
  url: string;
}

interface RefRemovedEvent extends JournalEvent {
  type: "ref.removed";
  node_id: string;
  ref_id: string;
}

interface RefStatusChangedEvent extends JournalEvent {
  type: "ref.status_changed";
  node_id: string;
  ref_id: string;
  from?: string;
  to: string;
  synced_at: string;
}

interface ScreenshotRecordedEvent extends JournalEvent {
  type: "screenshot.recorded";
  node_id: string;
  platform: PlatformId;
  /** The \`web\` screen format the shot is of; absent is the plain platform slot. */
  format?: FormatId;
  source: ScreenshotSource;
  form: ScreenshotForm;
  url?: string;
  commit?: string;
  order?: number;
  detail?: string;
}

interface ScreenshotRemovedEvent extends JournalEvent {
  type: "screenshot.removed";
  node_id: string;
  platform: PlatformId;
  /** The \`web\` screen format cleared; absent is the plain platform slot. */
  format?: FormatId;
}

type KnownJournalEvent =
  | NodeCreatedEvent
  | NodeUpdatedEvent
  | NodeStatusChangedEvent
  | DecisionStatusChangedEvent
  | NodeDeletedEvent
  | EdgeAddedEvent
  | EdgeRemovedEvent
  | ReleaseTaggedEvent
  | DeliverableShippedEvent
  | IdeaProposedEvent
  | RequestFiledEvent
  | RefAddedEvent
  | RefRemovedEvent
  | RefStatusChangedEvent
  | ScreenshotRecordedEvent
  | ScreenshotRemovedEvent
  | JournalBaselineEvent
  | QualityAuditCompletedEvent
  | QualityFindingOpenedEvent
  | QualityFindingResolvedEvent
  | QualityFindingAcceptedEvent
  | QualitySignalTrippedEvent;

interface ProjectBundle {
  /** Bundle Format contract version (docs/spec/bundle-format.md § Schema Versioning). Absent MUST be treated as 1. */
  schema_version?: number;
  project: Project;
  nodes: Node[];
  edges: Edge[];
  /** Optional embedded journal — the interchange projection (Level 2). Canonical storage is the JSONL sidecar; see docs/spec/journal.md. */
  journal?: JournalEvent[];
  /** Optional Kritik quality state — profile, assessments, findings (docs/rfcs/kritik.md § 4.1). Additive; the matrix is derived, never stored. */
  quality?: QualitySection;
  /** Optional weighing state — the project's own criteria sets (a positioning), matrices and assessments (docs/rfcs/weighing.md). Additive; served, cost and kept share are derived, never stored. */
  weighing?: WeighingSection;
}
\`\`\``;
