import { z } from "zod";
import {
  AnyStatusSchema,
  DecisionStatusSchema,
  EdgeTypeSchema,
  FormatSchema,
  PlatformSchema,
  SpeciesSchema,
  StakeCatalogSourceSchema,
  StakeEvidenceVoiceSchema,
  StakeFeltSchema,
  StakeFrequencySchema,
  StakeMattersSchema,
  StakeProvenanceSchema,
  StakeSpeciesSchema,
  StatusSchema,
  ValueSchema,
  type EdgeTypeId,
  type FormatId,
  type PlatformId,
  type SpeciesId,
  type StatusId,
  type ValueId,
} from "./enums";
import type { DecisionStatusId } from "./decision";
import type {
  StakeCatalogSource,
  StakeEvidence,
  StakeFelt,
  StakeFrequency,
  StakeMatters,
  StakeProvenanceId,
  StakeSpeciesId,
} from "./stake";
import { FlowPlaylistSchema, type FlowPlaylist } from "./playlist";
import { JournalEventSchema } from "./journal-events";
import { SCREENSHOT_FORMS, SCREENSHOT_SOURCES } from "./journal";
import type { JournalEvent, ScreenshotForm, ScreenshotSource } from "./journal";
import type { MapDefinition, MapDisplayOptions } from "./maps";
import type { ProductDefinition } from "./products";
import type { QualitySection } from "./quality";
import { QualitySectionSchema } from "./quality-schemas";
import type { WeighingSection } from "./weighing";
import { WeighingSectionSchema } from "./weighing-schemas";

export type PlatformStatusMap = Partial<Record<PlatformId, StatusId>>;
export const PlatformStatusMapSchema: z.ZodType<PlatformStatusMap> = z.partialRecord(
  PlatformSchema,
  // legacy-tolerant: migrateStatusVocabulary normalizes on load
  AnyStatusSchema as unknown as typeof StatusSchema,
).meta({ id: "PlatformStatusMap", description: "Per-platform status overrides for view nodes." });

export type PlatformNotesMap = Partial<Record<PlatformId, string>>;
export const PlatformNotesMapSchema: z.ZodType<PlatformNotesMap> = z.partialRecord(
  PlatformSchema,
  z.string(),
).meta({ id: "PlatformNotesMap", description: "Freeform per-platform notes." });

/**
 * Per-platform screenshot. Each value is a relative path (Kommit), an
 * absolute `https://` URL (hosted modes), or a `data:` URI (Lokal/legacy) —
 * see docs/spec/bundle-format.md § Asset Values. `validateBundle()` warns on
 * `data:` values above a size threshold; it never rejects them.
 */
export type PlatformScreenshotsMap = Partial<Record<PlatformId, string>>;
export const PlatformScreenshotsMapSchema: z.ZodType<PlatformScreenshotsMap> = z.partialRecord(
  PlatformSchema,
  z.string(),
).meta({
  id: "PlatformScreenshotsMap",
  description:
    "Per-platform screenshot: a relative path, an absolute URL, or a data URI (see docs/spec/bundle-format.md § Asset Values).",
});

/**
 * Provenance of the current shot in `platformScreenshots[platform]`, written
 * only by the `record_screenshot` / `remove_screenshot` ops (mutate.ts). Every
 * field is optional because a removed slot keeps `ci_order`, the ingest
 * watermark: the highest CI `order` ever accepted for this slot. It survives a
 * manual shot and a removal, so a late CI re-run of an older commit can never
 * overwrite a shot a person recorded after it (spec § 4).
 */
export interface PlatformScreenshotMeta {
  ts?: string;
  source?: ScreenshotSource;
  form?: ScreenshotForm;
  commit?: string;
  order?: number;
  ci_order?: number;
}
export const PlatformScreenshotMetaSchema: z.ZodType<PlatformScreenshotMeta> = z
  .object({
    ts: z.string().optional().meta({ description: "ISO 8601 timestamp of when the current shot was recorded." }),
    source: z.enum(SCREENSHOT_SOURCES).optional().meta({ description: "Who recorded the current shot: ci or manual." }),
    form: z.enum(SCREENSHOT_FORMS).optional().meta({ description: "Asset form of the slot value: url, path or data (see Asset Values)." }),
    commit: z.string().optional().meta({ description: "The sha a CI shot was rendered from." }),
    order: z.number().int().nonnegative().optional().meta({ description: "That commit's height on the default branch." }),
    ci_order: z.number().int().nonnegative().optional().meta({ description: "The highest CI order ever accepted for this slot, kept across a manual shot and a removal so a late CI re-run cannot overwrite a newer shot." }),
  })
  .meta({ id: "PlatformScreenshotMeta", description: "Provenance of the current per-platform screenshot and the CI order watermark." });

export type PlatformScreenshotMetaMap = Partial<Record<PlatformId, PlatformScreenshotMeta>>;
export const PlatformScreenshotMetaMapSchema: z.ZodType<PlatformScreenshotMetaMap> = z
  .partialRecord(PlatformSchema, PlatformScreenshotMetaSchema)
  .meta({ id: "PlatformScreenshotMetaMap", description: "Per-platform screenshot provenance (see PlatformScreenshotMeta)." });

/**
 * Per-format screenshot of the `web` platform: the same asset values as
 * {@link PlatformScreenshotsMap}, keyed by format. Status stays per platform;
 * only the image splits.
 */
export type WebFormatScreenshotsMap = Partial<Record<FormatId, string>>;
export const WebFormatScreenshotsMapSchema: z.ZodType<WebFormatScreenshotsMap> = z.partialRecord(
  FormatSchema,
  z.string(),
).meta({
  id: "WebFormatScreenshotsMap",
  description:
    "Per-format web screenshot: a relative path, an absolute URL, or a data URI (see docs/spec/bundle-format.md § Asset Values).",
});

export type WebFormatScreenshotMetaMap = Partial<Record<FormatId, PlatformScreenshotMeta>>;
export const WebFormatScreenshotMetaMapSchema: z.ZodType<WebFormatScreenshotMetaMap> = z
  .partialRecord(FormatSchema, PlatformScreenshotMetaSchema)
  .meta({ id: "WebFormatScreenshotMetaMap", description: "Per-format web screenshot provenance (see PlatformScreenshotMeta)." });

/**
 * Known external-reference types (docs/spec/bundle-format.md § References).
 * Unrecognized `type` values are preserved, never rejected — the `(string & {})`
 * arm of `Ref.type` and the free-form `z.string()` in `RefSchema` keep them
 * round-tripping so unknown types can render as generic links.
 */
export type RefType =
  | "figma"
  | "github-issue"
  | "gitlab-issue"
  | "linear-issue"
  | "github-pr"
  | "gitlab-mr"
  | "url";

export interface Ref {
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

export const RefSchema: z.ZodType<Ref> = z
  .object({
    id: z.string().meta({ description: "Unique within the node, kebab-case (e.g. \"gh-142\")." }),
    type: z.string().meta({
      description:
        "Ref type: figma | github-issue | gitlab-issue | linear-issue | github-pr | gitlab-mr | url. Unrecognized values are preserved and render as generic links.",
    }),
    url: z.string().meta({ description: "Canonical external URL." }),
    title: z.string().optional().meta({ description: "Display label." }),
    external_status: z.string().optional().meta({
      description: "Mirrored external state, verbatim (e.g. \"open\", \"merged\", \"In Progress\").",
    }),
    // legacy-tolerant: migrateStatusVocabulary normalizes on load
    status_mapped: (AnyStatusSchema as unknown as typeof StatusSchema).optional().meta({
      description:
        "Optional mapping of external_status into the arkaik lifecycle. Advisory display data — never mutates node.status.",
    }),
    platform: PlatformSchema.optional().meta({ description: "Optional scoping to one platform variant." }),
    synced_at: z.string().optional().meta({ description: "ISO 8601 — when external_status was last mirrored." }),
  })
  .meta({ id: "Ref", description: "A typed external reference on a node (docs/spec/bundle-format.md § References)." });

export interface NodeMetadata extends Record<string, unknown> {
  stage?: string;
  /** Non-empty = the node is blocked at its current status. A node id (rendered as a link) or free text. */
  blocked_by?: string;
  playlist?: FlowPlaylist;
  platformNotes?: PlatformNotesMap;
  platformStatuses?: PlatformStatusMap;
  platformScreenshots?: PlatformScreenshotsMap;
  /** Provenance of each current screenshot plus the CI order watermark; written by the screenshot ops only. */
  platformScreenshotMeta?: PlatformScreenshotMetaMap;
  /** The `web` platform's screenshots per format, beside (never inside) `platformScreenshots`. */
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

export const NodeMetadataSchema: z.ZodType<NodeMetadata> = z
  .object({
    stage: z.string().optional(),
    blocked_by: z.string().optional().meta({
      description: "Non-empty = blocked at the current status. A node id (rendered as a link) or free text naming the dependency.",
    }),
    playlist: FlowPlaylistSchema.optional(),
    platformNotes: PlatformNotesMapSchema.optional(),
    platformStatuses: PlatformStatusMapSchema.optional(),
    platformScreenshots: PlatformScreenshotsMapSchema.optional(),
    platformScreenshotMeta: PlatformScreenshotMetaMapSchema.optional(),
    webFormatScreenshots: WebFormatScreenshotsMapSchema.optional(),
    webFormatScreenshotMeta: WebFormatScreenshotMetaMapSchema.optional(),
    refs: z.array(RefSchema).optional().meta({ description: "Typed external references on the node." }),
    gherkin: z.string().optional().meta({
      description: "Acceptance nodes only: exactly one Given/When/Then scenario (the How). A second scenario is a second acceptance node.",
    }),
    values: z.array(ValueSchema).optional().meta({
      description: "Acceptance nodes only: 1..n Bain value elements served (the Why).",
    }),
    product: z.string().optional().meta({
      description: "Product membership (docs/spec/bundle-format.md § Products); flow, view, and acceptance only.",
    }),
    decision_status: DecisionStatusSchema.optional().meta({
      description:
        "Decision nodes only: proposed | approved | enacted | rejected | deprecated | superseded. The node's lifecycle status is kept in sync (spec §2).",
    }),
    context: z.string().optional().meta({
      description: "Decision nodes only: Context — the Why (markdown).",
    }),
    consequences: z.string().optional().meta({
      description: "Decision nodes only: Consequences — the How (markdown).",
    }),
    decided_at: z.string().optional().meta({
      description: "Decision nodes only: ISO 8601 date the decision was made.",
    }),
    stake_species: StakeSpeciesSchema.optional().meta({
      description: "Stake nodes only: bug | friction | need | requirement | risk | defect.",
    }),
    provenance: StakeProvenanceSchema.optional().meta({
      description: "Stake nodes only: observed (default when absent) or anticipated.",
    }),
    catalog: z
      .object({
        source: StakeCatalogSourceSchema,
        id: z.string().meta({ description: "A Kritik criterion id (SAF-01) or a value id (reduces-anxiety). Nothing else is copied." }),
      })
      .optional()
      .meta({ description: "Stake nodes only: link into the Kritik criteria or the value pyramid, by id." }),
    evidence: z
      .array(
        z
          .object({
            event_id: z.string().optional().meta({ description: "The journal event (a request.filed) the evidence came from." }),
            quote: z.string().optional().meta({ description: "The line that matters, exactly as voiced." }),
            voice: StakeEvidenceVoiceSchema.optional().meta({ description: "Who voiced it: person | maintainer | agent." }),
            date: z.string().optional().meta({ description: "ISO 8601 date the evidence was voiced." }),
          })
          .catchall(z.unknown()),
      )
      .optional()
      .meta({ description: "Stake nodes only: the signals behind the stake, one entry per signal. Written at qualification." }),
    felt: StakeFeltSchema.optional(),
    matters: StakeMattersSchema.optional(),
    frequency: StakeFrequencySchema.optional(),
    reverify_every_days: z.number().optional().meta({
      description: "Stake nodes only: the verified half expires this many days after the latest check. A positive number.",
    }),
    verified_criterion_version: z.number().optional().meta({
      description: "Stake nodes only: the Kritik criterion version a requirement was last verified against. An integer from 1.",
    }),
    suggested_by: z.string().optional().meta({
      description: "Option nodes only: the id of the request.filed journal event that seeded this option.",
    }),
    closed_options: z
      .array(
        z
          .object({
            option_id: z.string().meta({ description: "The id of the option that was not chosen." }),
            reason: z.string().meta({ description: "Why it was not chosen." }),
          })
          .catchall(z.unknown()),
      )
      .optional()
      .meta({ description: "Decision nodes only: the options that lost, each with the reason." }),
  })
  .catchall(z.unknown())
  .meta({ id: "NodeMetadata", description: "Optional metadata for a node." });

export interface Node {
  id: string;
  project_id: string;
  species: SpeciesId;
  title: string;
  description?: string;
  status: StatusId;
  platforms: PlatformId[];
  metadata?: NodeMetadata;
}

export const NodeSchema: z.ZodType<Node> = z.object({
  id: z.string().meta({ description: "Unique node ID. Convention: prefix with species — F- (flow), V- (view), DM- (data-model), API- (api-endpoint), AC- (acceptance), DEC- (decision), STK- (stake), OPT- (option)." }),
  project_id: z.string().meta({ description: "Must match project.id." }),
  species: SpeciesSchema,
  title: z.string().meta({ description: "Human-readable node title." }),
  description: z.string().optional().meta({ description: "Optional description of the node's purpose." }),
  // legacy-tolerant: migrateStatusVocabulary normalizes on load
  status: AnyStatusSchema as unknown as typeof StatusSchema,
  platforms: z.array(PlatformSchema).meta({ description: "One or more target platforms." }),
  metadata: NodeMetadataSchema.optional(),
}).meta({ id: "Node" });

export interface Edge {
  id: string;
  project_id: string;
  source_id: string;
  target_id: string;
  edge_type: EdgeTypeId;
  metadata?: Record<string, unknown>;
}

export const EdgeSchema: z.ZodType<Edge> = z.object({
  id: z.string().meta({ description: "Unique edge ID. Convention: e-{source_id}-{target_id}." }),
  project_id: z.string().meta({ description: "Must match project.id." }),
  source_id: z.string().meta({ description: "ID of the source node." }),
  target_id: z.string().meta({ description: "ID of the target node." }),
  edge_type: EdgeTypeSchema,
  metadata: z.record(z.string(), z.unknown()).optional().meta({ description: "Optional edge metadata." }),
}).meta({ id: "Edge" });

/**
 * Card rendering for a canvas map (docs/spec/maps.md § Display Options). As
 * lenient as the definition around it: the mode fields parse as free strings so
 * an unknown value is a `validateBundle()` warning and a renderer fallback,
 * never a parse rejection.
 */
export const MapDisplayOptionsSchema: z.ZodType<MapDisplayOptions> = z
  .object({
    images: z.boolean().optional().meta({ description: "Screenshot (or cover) art on view cards." }),
    flow_platforms: z.string().optional().meta({
      description: "A flow card's platform delivery: rings (default) | bars.",
    }),
    view_platforms: z.string().optional().meta({
      description: "A view card's platform availability: chips (default) | rows.",
    }),
    minimap_color: z.string().optional().meta({
      description: "What a minimap node's fill encodes: status (default) | species.",
    }),
  })
  .catchall(z.unknown())
  .meta({ id: "MapDisplayOptions", description: "How a map draws its cards (docs/spec/maps.md § Display Options)." });

/**
 * A stored map definition (docs/spec/maps.md). Deliberately lenient: `kind`,
 * `species`, and `edge_types` parse as free strings so an unknown value is a
 * `validateBundle()` *warning* (map-unknown-*), never a parse rejection — a
 * stale map must not fail an import. The canonical type and the projection
 * functions live in `./maps` (zod-free).
 */
export const MapDefinitionSchema: z.ZodType<MapDefinition> = z
  .object({
    id: z.string().meta({
      description: "Kebab-case, unique within the project; built-in ids (journey, system, screens) are reserved.",
    }),
    title: z.string().meta({ description: "Display title." }),
    description: z.string().optional().meta({ description: "What this map is for." }),
    kind: z.string().meta({
      description:
        "Map kind: journey | system | screens. Selects the renderer and selection defaults; unrecognized kinds are preserved and listed as unrenderable.",
    }),
    species: z.array(z.string()).optional().meta({
      description: "Node filter; defaults by kind (journey: flow+view; system: view+api-endpoint+data-model; screens: flow+view).",
    }),
    edge_types: z.array(z.string()).optional().meta({
      description: "Edge filter; defaults by kind (journey: composes; system: calls+displays+queries; screens: none).",
    }),
    root_node_id: z.string().optional().meta({
      description: "Scope anchor: the subgraph is the undirected neighborhood reachable from this node.",
    }),
    product: z.string().optional().meta({ description: "Product scope; absent = every product." }),
    depth: z.number().optional().meta({ description: "Traversal bound from the root; absent = unbounded." }),
    layout: z
      .object({ direction: z.string().optional() })
      .catchall(z.unknown())
      .optional()
      .meta({ description: "Renderer layout hints (e.g. direction: DOWN | RIGHT)." }),
    display: MapDisplayOptionsSchema.optional().meta({
      description: "Card rendering; the human twin is project.metadata.map_display[id].",
    }),
  })
  .catchall(z.unknown())
  .meta({ id: "MapDefinition", description: "A stored map definition (docs/spec/maps.md § MapDefinition)." });

/**
 * A product definition (docs/spec/bundle-format.md § Products). Deliberately
 * lenient, exactly like `MapDefinitionSchema`: unknown keys round-trip, and the
 * cross-checks against the graph live in `validate.ts` as warnings. The
 * zod-free types and projections live in `./products`.
 */
export const ProductDefinitionSchema: z.ZodType<ProductDefinition> = z
  .object({
    id: z.string().meta({ description: "Kebab-case, unique within the project." }),
    title: z.string().meta({ description: "Display title." }),
    description: z.string().optional().meta({ description: "What this product is." }),
    platforms: z.array(PlatformSchema).meta({
      description: "The platforms this product can ship on; empty means availability is not tracked.",
    }),
    web_formats: z.array(FormatSchema).optional().meta({
      description: "The screen formats web screenshots can take (mobile, desktop); meaningful only when platforms has web.",
    }),
    root_node_id: z.string().optional().meta({ description: "This product's journey anchor." }),
  })
  .catchall(z.unknown())
  .meta({ id: "ProductDefinition", description: "A product definition (docs/spec/bundle-format.md § Products)." });

export interface ProjectMetadata extends Record<string, unknown> {
  /**
   * @deprecated Superseded by the per-map `map_display` below. Still parsed,
   * validated, and round-tripped; no renderer reads it.
   */
  view_card_variant?: "compact" | "large";
  maps?: MapDefinition[];
  /** Per-map display overrides keyed by map id — built-ins included. */
  map_display?: Record<string, MapDisplayOptions>;
  products?: ProductDefinition[];
  /** Federation (pollen) settings for hosted serving; `plant` is the ariko plant slug this project anchors to. */
  pollen?: { plant?: string } & Record<string, unknown>;
}

export const ProjectMetadataSchema: z.ZodType<ProjectMetadata> = z
  .object({
    view_card_variant: z.enum(["compact", "large"]).optional(),
    maps: z.array(MapDefinitionSchema).optional().meta({
      description: "Stored map definitions (docs/spec/maps.md § Storage) — additive; unknown fields preserved.",
    }),
    map_display: z.record(z.string(), MapDisplayOptionsSchema).optional().meta({
      description:
        "Per-map display overrides keyed by map id (docs/spec/maps.md § Display Options) — the only path open to the built-in maps.",
    }),
    products: z.array(ProductDefinitionSchema).optional().meta({
      description: "Product definitions (docs/spec/bundle-format.md § Products) — additive; unknown fields preserved.",
    }),
    pollen: z
      .object({ plant: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).optional() })
      .catchall(z.unknown())
      .optional()
      .meta({ description: "Federation settings — docs/spec/services.md § Pollen feed. `plant` enables the feed." }),
  })
  .catchall(z.unknown())
  .meta({ id: "ProjectMetadata", description: "Optional project-level UI settings." });

export interface Project {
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

export const ProjectSchema: z.ZodType<Project> = z.object({
  id: z.string().meta({ description: "Unique project identifier." }),
  title: z.string().meta({ description: "Project title." }),
  description: z.string().optional().meta({ description: "Optional project description." }),
  version: z.string().optional().meta({
    description:
      "Current version label of the mapped product (free-form; semver recommended, not required). Version history lives in the journal as release.tagged events.",
  }),
  root_node_id: z.string().optional().meta({
    description: "ID of the root node used as the canvas entry point. Should reference an existing node.",
  }),
  metadata: ProjectMetadataSchema.optional(),
  created_at: z.string().meta({ description: "ISO 8601 creation timestamp." }),
  updated_at: z.string().meta({ description: "ISO 8601 last-update timestamp." }),
  archived_at: z.string().nullable().optional().meta({
    description: "ISO 8601 archive timestamp, or null if active.",
  }),
}).catchall(z.unknown()).meta({ id: "Project" });

export interface ProjectBundle {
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

export const ProjectBundleSchema: z.ZodType<ProjectBundle> = z.object({
  schema_version: z.number().int().optional().meta({
    description:
      "Bundle Format contract version. Absent means 1 (docs/spec/bundle-format.md § Schema Versioning). Older versions migrate through an explicit chain; unknown fields from newer versions are preserved on re-export.",
  }),
  project: ProjectSchema,
  nodes: z.array(NodeSchema).meta({ description: "All nodes in the project graph." }),
  edges: z.array(EdgeSchema).meta({ description: "All edges (relationships) between nodes." }),
  journal: z.array(JournalEventSchema).optional().meta({
    description:
      "Optional embedded journal events — the Level 2 interchange projection (docs/spec/journal.md). Canonical storage in repos is the JSONL sidecar; a bundle without a journal is Level 0/1, not an error.",
  }),
  quality: QualitySectionSchema.optional().meta({
    description:
      "Optional Kritik quality state (docs/rfcs/kritik.md \u00a7 4.1) \u2014 the pinned pack version, the project's surface profile, its assessments and findings. Additive: a bundle without it is not an error, and the comparative matrix is derived from it (deriveQualityMatrix), never stored.",
  }),
  weighing: WeighingSectionSchema.optional().meta({
    description:
      "Optional weighing state (docs/rfcs/weighing.md) \u2014 the project's own criteria sets (a positioning), matrices and assessments, each assessment carrying its scorer, confidence and basis. Additive: a bundle without it is not an error, and every weight, served and cost figure is derived from it, never stored.",
  }),
}).catchall(z.unknown()).meta({
  id: "ProjectBundle",
  title: "Arkaik ProjectBundle",
  description:
    "The import/export format for an Arkaik product graph. Contains a project, its nodes (flows, views, data models, API endpoints), and edges (relationships between nodes).",
});
