/**
 * Zod schemas for journal events (docs/spec/journal.md § Event Vocabulary).
 *
 * The zod half of the journal (the zod-free half — types, ordering, JSONL
 * parsing, cross-check — lives in journal.ts). {@link JournalEventSchema} is
 * the lenient envelope the bundle embeds: it validates `id`/`ts`/`type` and
 * preserves every other field via `.catchall`, so unknown `type` values and
 * forward-compatible fields survive a parse→rewrite round-trip. The per-type
 * schemas model the v1 vocabulary for consumers who want to strictly validate a
 * known event; they too keep unknown fields, so forward-compat data is never
 * stripped even from a recognized event.
 */

import { z } from "zod";
import { AnyStatusSchema, DecisionStatusSchema, EdgeTypeSchema, PlatformSchema, SpeciesSchema, StakeProvenanceSchema } from "./enums";
import { SCREENSHOT_FORMS, SCREENSHOT_SOURCES, SIGNAL_SOURCE_KINDS } from "./journal";
import { WeighingAssessmentBasisSchema, WeighingConfidenceSchema, WeighingCriteriaSetSchema, WeighingScorerSchema } from "./weighing-schemas";
import type { JournalEvent } from "./journal";

/** Shared envelope fields (docs/spec/journal.md § Event Envelope). */
const envelope = {
  id: z.string().meta({ description: "ULID — sortable, collision-free without coordination." }),
  ts: z.string().meta({ description: "ISO 8601 timestamp." }),
  actor: z.string().optional().meta({ description: "Who/what wrote it (e.g. \"claude-code\", \"arkaik-ci\")." }),
  v: z.number().int().optional().meta({ description: "Reserved per-event payload version; absent today." }),
};

/**
 * The lenient event envelope embedded in a bundle's `journal[]`. Validates the
 * envelope, tolerates unknown `type` values, and preserves unknown fields
 * (forward compatibility). Events carry no `project_id`.
 */
export const JournalEventSchema: z.ZodType<JournalEvent> = z
  .object({
    ...envelope,
    type: z.string().meta({ description: "Event type — the v1 vocabulary in docs/spec/journal.md, or an unknown forward-compatible value." }),
  })
  .catchall(z.unknown())
  .meta({
    id: "JournalEvent",
    description:
      "One append-only journal event. Type-specific payload fields sit flat on the object; unknown types and fields are preserved on rewrite (forward compatibility). See docs/spec/journal.md.",
  });

export const NodeCreatedEventSchema = z
  .object({ ...envelope, type: z.literal("node.created"), node_id: z.string(), species: SpeciesSchema, title: z.string() })
  .catchall(z.unknown());

export const NodeUpdatedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("node.updated"),
    node_id: z.string(),
    fields: z.array(z.string()),
    from: z.unknown().optional(),
    to: z.unknown().optional(),
  })
  .catchall(z.unknown());

export const NodeStatusChangedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("node.status_changed"),
    node_id: z.string(),
    // History is never rewritten (docs/spec/journal.md): pre-v3 events keep
    // their legacy status ids, so strict per-type validation must accept them.
    from: AnyStatusSchema,
    to: AnyStatusSchema,
    platform: PlatformSchema.optional(),
    detail: z.string().optional(),
  })
  .catchall(z.unknown());

export const DecisionStatusChangedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("decision.status_changed"),
    node_id: z.string(),
    from: DecisionStatusSchema,
    to: DecisionStatusSchema,
  })
  .catchall(z.unknown());

export const NodeDeletedEventSchema = z
  .object({ ...envelope, type: z.literal("node.deleted"), node_id: z.string() })
  .catchall(z.unknown());

export const EdgeAddedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("edge.added"),
    edge_id: z.string(),
    source_id: z.string(),
    target_id: z.string(),
    edge_type: EdgeTypeSchema,
  })
  .catchall(z.unknown());

export const EdgeRemovedEventSchema = z
  .object({ ...envelope, type: z.literal("edge.removed"), edge_id: z.string() })
  .catchall(z.unknown());

export const ReleaseTaggedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("release.tagged"),
    version: z.string(),
    notes: z.string().optional(),
    platform: PlatformSchema.optional(),
  })
  .catchall(z.unknown());

export const DeliverableShippedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("deliverable.shipped"),
    deliverable_id: z.string(),
    title: z.string(),
    summary: z.string().optional(),
    url: z.string().optional(),
    node_ids: z.array(z.string()).optional(),
    platform: PlatformSchema.optional(),
    lab_note: z
      .object({
        en: z.object({ title: z.string(), summary: z.string() }).catchall(z.unknown()),
        fr: z.object({ title: z.string().optional(), summary: z.string().optional() }).catchall(z.unknown()).optional(),
        suggested: z.record(z.string(), z.unknown()).optional(),
      })
      .catchall(z.unknown())
      .optional()
      .meta({ description: "The Lab Note a merged PR carried (slice 3); en.title/en.summary required when present." }),
  })
  .catchall(z.unknown());

export const IdeaProposedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("idea.proposed"),
    title: z.string(),
    description: z.string().optional(),
    node_id: z.string().optional(),
  })
  .catchall(z.unknown());

export const RequestFiledEventSchema = z
  .object({
    ...envelope,
    type: z.literal("request.filed"),
    title: z.string(),
    description: z.string().optional(),
    source: z.string().optional().meta({ description: "The source's own name, a free string (\"user\", \"beta-feedback\"). Never retyped." }),
    node_id: z.string().optional(),
    source_kind: z.enum(SIGNAL_SOURCE_KINDS).optional().meta({
      description: "What sort of source: ticket | interview | form | feedback | audit-finding | idea | benchmark | other. Absent on a legacy request.",
    }),
    verbatim: z.string().optional().meta({ description: "The input exactly as voiced, never edited." }),
    provenance: StakeProvenanceSchema.optional().meta({ description: "observed (default when absent) or anticipated." }),
    stake_ids: z.array(z.string()).optional().meta({ description: "Stakes known at filing time. The durable link is the stake's metadata.evidence[]." }),
    finding_id: z.string().optional().meta({ description: "source_kind audit-finding: the Kritik finding. Never put an F-… id in node_id or stake_ids." }),
    criterion_id: z.string().optional().meta({ description: "source_kind audit-finding: the criterion the finding was raised against." }),
    url: z.string().optional().meta({ description: "An external reference for the source item." }),
  })
  .catchall(z.unknown());

export const RefAddedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("ref.added"),
    node_id: z.string(),
    ref_id: z.string(),
    ref_type: z.string(),
    url: z.string(),
  })
  .catchall(z.unknown());

export const RefRemovedEventSchema = z
  .object({ ...envelope, type: z.literal("ref.removed"), node_id: z.string(), ref_id: z.string() })
  .catchall(z.unknown());

export const RefStatusChangedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("ref.status_changed"),
    node_id: z.string(),
    ref_id: z.string(),
    from: z.string().optional(),
    to: z.string(),
    synced_at: z.string(),
  })
  .catchall(z.unknown());

/**
 * The `web` screen format a screenshot event is about (docs/spec/journal.md).
 * Deliberately `unknown`, not the format enum: an event naming a format this
 * build does not know must still parse and keep its value, because the journal
 * is append-only and a newer writer's event must survive an older reader. The
 * reducers in screenshots.ts are what treat such an event as belonging to no slot.
 */
const screenshotFormat = z.unknown().optional().meta({
  description:
    "The web screen format (mobile, desktop) the shot is of; absent is the plain platform slot. Only web has formats. An unknown value is kept, and the event belongs to no slot.",
});

export const ScreenshotRecordedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("screenshot.recorded"),
    node_id: z.string(),
    platform: PlatformSchema,
    format: screenshotFormat,
    source: z.enum(SCREENSHOT_SOURCES),
    form: z.enum(SCREENSHOT_FORMS),
    url: z.string().optional(),
    commit: z.string().optional(),
    order: z.number().int().nonnegative().optional(),
    detail: z.string().optional(),
  })
  .catchall(z.unknown());

export const ScreenshotRemovedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("screenshot.removed"),
    node_id: z.string(),
    platform: PlatformSchema,
    format: screenshotFormat,
  })
  .catchall(z.unknown());

/**
 * The journal-coverage marker (docs/spec/journal.md § Event Vocabulary). An
 * empty `node_ids` is allowed by the shape but pointless — writers only emit it
 * when the list is non-empty.
 */
export const JournalBaselineEventSchema = z
  .object({ ...envelope, type: z.literal("journal.baseline"), node_ids: z.array(z.string()) })
  .catchall(z.unknown());

/**
 * Kritik events (docs/rfcs/kritik.md § 3.2). They already parse and round-trip
 * in released Arkaik through the lenient envelope's open `type` — these are the
 * strict shapes for consumers that want them, so monitoring could start
 * shipping quality history before any of it had a UI.
 *
 * `actor` stays optional here, as on every other event: the envelope is one
 * shape and this is not the layer that argues about provenance. Score authority
 * (RFC § 8.2) is enforced where Arkaik enforces everything else that must not
 * brick an import — `validateBundle()` warns on a quality event with no actor,
 * so a human score and an agent score stay tellable apart without a hard gate.
 */
export const QualityAuditCompletedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("quality.audit.completed"),
    audit_id: z.string(),
    framework_version: z.string(),
    commit: z.string().optional(),
    scores: z.record(z.string(), z.record(z.string(), z.number())).optional(),
    counts: z
      .object({
        critical: z.number().optional(),
        high: z.number().optional(),
        medium: z.number().optional(),
        low: z.number().optional(),
        info: z.number().optional(),
      })
      .catchall(z.unknown())
      .optional(),
    // A scoped re-audit (issue #443). Optional and catchall like `counts`:
    // older readers ignore it, and its `scores` stay the same shape either way.
    scope: z
      .object({
        partial: z.boolean().optional(),
        cells: z.number().optional(),
        since: z.string().optional(),
      })
      .catchall(z.unknown())
      .optional(),
    // A reading synthesized from a stored audit that arrived without one (issue #472).
    baseline: z.boolean().optional(),
  })
  .catchall(z.unknown());

/**
 * One (criterion × surface) score written by a hosted session (issue #473) —
 * the hosted twin of a row in an audit's `scores.json`. The read folds these
 * latest-wins per cell over `snapshot.quality.assessments`, the rule
 * `loadCurrentQualitySection` applies across audit dirs. `scope.since` is the
 * recorded audit the scoped re-audit was measured from.
 */
export const QualityAssessmentScoredEventSchema = z
  .object({
    ...envelope,
    type: z.literal("quality.assessment.scored"),
    audit_id: z.string(),
    criterion_id: z.string(),
    surface: z.string(),
    level: z.number().int().min(0).max(4),
    evidence: z.string(),
    commit: z.string().optional(),
    scope: z.object({ since: z.string().optional() }).catchall(z.unknown()).optional(),
  })
  .catchall(z.unknown());

export const QualityFindingOpenedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("quality.finding.opened"),
    finding_id: z.string(),
    criterion_id: z.string(),
    surface: z.string(),
    severity: z.string(),
    priority: z.string(),
    title: z.string(),
    node_ids: z.array(z.string()).optional(),
    issue_url: z.string().optional(),
  })
  .catchall(z.unknown());

export const QualityFindingResolvedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("quality.finding.resolved"),
    finding_id: z.string(),
    resolved_by: z.string().optional(),
    node_ids: z.array(z.string()).optional(),
  })
  .catchall(z.unknown());

export const QualityFindingAcceptedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("quality.finding.accepted"),
    finding_id: z.string(),
    reason: z.string(),
    node_ids: z.array(z.string()).optional(),
  })
  .catchall(z.unknown());

export const QualitySignalTrippedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("quality.signal.tripped"),
    criterion_id: z.string(),
    surface: z.string(),
    signal: z.string(),
    commit: z.string().optional(),
    detail: z.string().optional(),
  })
  .catchall(z.unknown());

/**
 * Weighing events (docs/rfcs/weighing.md). Written away from a checkout — a
 * hosted session, a browser project — where there is no `docs/weighing/` sidecar
 * to hold them; in a repository the sidecar is the record and no event is
 * written. The read folds them over `snapshot.weighing` latest-wins
 * (`foldWeighingEvents`). The payload is an assessment minus its `ts`, which is
 * the envelope's.
 */
export const WeighingAssessmentRecordedEventSchema = z
  .object({
    ...envelope,
    type: z.literal("weighing.assessment.recorded"),
    matrix: z.string(),
    subject: z.string(),
    criterion: z.string(),
    level: z.number().int(),
    scorer: WeighingScorerSchema,
    confidence: WeighingConfidenceSchema,
    evidence: z.string().optional(),
    refs: z.array(z.string()).optional(),
    basis: WeighingAssessmentBasisSchema.optional(),
    run: z.string().optional(),
    p_serves: z.number().min(0).max(1).optional(),
    p_costs: z.number().min(0).max(1).optional(),
  })
  .catchall(z.unknown());

/** A criteria set saved whole — latest-wins by set id. How a positioning is written away from a checkout. */
export const WeighingSetSavedEventSchema = z
  .object({ ...envelope, type: z.literal("weighing.set.saved"), set: WeighingCriteriaSetSchema })
  .catchall(z.unknown());

/** Per-type schemas keyed by `type`, for validating a single known event. */
export const JOURNAL_EVENT_SCHEMAS = {
  "node.created": NodeCreatedEventSchema,
  "node.updated": NodeUpdatedEventSchema,
  "node.status_changed": NodeStatusChangedEventSchema,
  "decision.status_changed": DecisionStatusChangedEventSchema,
  "node.deleted": NodeDeletedEventSchema,
  "edge.added": EdgeAddedEventSchema,
  "edge.removed": EdgeRemovedEventSchema,
  "release.tagged": ReleaseTaggedEventSchema,
  "deliverable.shipped": DeliverableShippedEventSchema,
  "idea.proposed": IdeaProposedEventSchema,
  "request.filed": RequestFiledEventSchema,
  "ref.added": RefAddedEventSchema,
  "ref.removed": RefRemovedEventSchema,
  "ref.status_changed": RefStatusChangedEventSchema,
  "screenshot.recorded": ScreenshotRecordedEventSchema,
  "screenshot.removed": ScreenshotRemovedEventSchema,
  "journal.baseline": JournalBaselineEventSchema,
  "quality.audit.completed": QualityAuditCompletedEventSchema,
  "quality.assessment.scored": QualityAssessmentScoredEventSchema,
  "quality.finding.opened": QualityFindingOpenedEventSchema,
  "quality.finding.resolved": QualityFindingResolvedEventSchema,
  "quality.finding.accepted": QualityFindingAcceptedEventSchema,
  "quality.signal.tripped": QualitySignalTrippedEventSchema,
  "weighing.assessment.recorded": WeighingAssessmentRecordedEventSchema,
  "weighing.set.saved": WeighingSetSavedEventSchema,
} as const;

/**
 * Strict union of every known v1 event. Rejects unknown `type` values — use it
 * only when you deliberately want that; the bundle itself embeds the lenient
 * {@link JournalEventSchema} so unknown types round-trip.
 */
export const KnownJournalEventSchema = z.union([
  NodeCreatedEventSchema,
  NodeUpdatedEventSchema,
  NodeStatusChangedEventSchema,
  DecisionStatusChangedEventSchema,
  NodeDeletedEventSchema,
  EdgeAddedEventSchema,
  EdgeRemovedEventSchema,
  ReleaseTaggedEventSchema,
  DeliverableShippedEventSchema,
  IdeaProposedEventSchema,
  RequestFiledEventSchema,
  RefAddedEventSchema,
  RefRemovedEventSchema,
  RefStatusChangedEventSchema,
  ScreenshotRecordedEventSchema,
  ScreenshotRemovedEventSchema,
  JournalBaselineEventSchema,
  QualityAuditCompletedEventSchema,
  QualityAssessmentScoredEventSchema,
  QualityFindingOpenedEventSchema,
  QualityFindingResolvedEventSchema,
  QualityFindingAcceptedEventSchema,
  QualitySignalTrippedEventSchema,
  WeighingAssessmentRecordedEventSchema,
  WeighingSetSavedEventSchema,
]);
