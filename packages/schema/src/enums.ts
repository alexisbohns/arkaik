import { z } from "zod";
import { SPECIES_IDS, STATUS_IDS, PLATFORM_IDS, FORMAT_IDS, EDGE_TYPE_IDS, VALUE_IDS, VALUE_TIER_IDS } from "./ids";
import { LEGACY_STATUS_IDS } from "./legacy-status";
import { DECISION_STATUS_IDS } from "./decision";
import {
  STAKE_CATALOG_SOURCES,
  STAKE_EVIDENCE_VOICES,
  STAKE_FELT_IDS,
  STAKE_FREQUENCY_IDS,
  STAKE_PROVENANCE_IDS,
  STAKE_SPECIES_IDS,
} from "./stake";

export { SPECIES_IDS, STATUS_IDS, PLATFORM_IDS, FORMAT_IDS, isFormatId, EDGE_TYPE_IDS, VALUE_IDS, VALUE_TIER_IDS, VALUE_TIERS } from "./ids";
export { VALID_EDGE_SEMANTICS, isValidEdgeSemantic, edgeTypesForSpeciesPair } from "./ids";
export type { SpeciesId, StatusId, PlatformId, FormatId, EdgeTypeId, ValueId, ValueTierId } from "./ids";

export const SpeciesSchema = z.enum(SPECIES_IDS).meta({
  id: "Species",
  description:
    "The species of a node. flow = ordered sequence of views/sub-flows. view = reusable page or screen. data-model = data entity/table. api-endpoint = API endpoint. acceptance = a testable promise (one Given/When/Then) with per-platform status. decision = an ADR-style record (context, consequences, supersession). stake = something that matters about the product (a bug, friction, need, requirement, risk or defect), anchored to the anatomy by concerns edges. option = one way to address a stake, never without a stake, weighed against the other options for it.",
});

export const StatusSchema = z.enum(STATUS_IDS).meta({
  id: "Status",
  description: "Lifecycle status of a node.",
});

/**
 * Status as persisted data may carry it: the current vocabulary plus the two
 * pre-v3 legacy ids (`prioritized`, `blocked`). Used for bundle fields and
 * journal `from`/`to` so an old bundle parses BEFORE the migration chain runs
 * (parse happens first on every import path). Everything the app newly writes
 * uses the strict {@link StatusSchema}; `migrateStatusVocabulary` erases legacy
 * ids from live data on load.
 */
export const AnyStatusSchema = z.enum([...STATUS_IDS, ...LEGACY_STATUS_IDS]).meta({
  id: "AnyStatus",
  description:
    "Lifecycle status as stored: the current vocabulary, or a legacy id (prioritized, blocked) accepted from pre-v3 bundles and migrated on load.",
});

export const PlatformSchema = z.enum(PLATFORM_IDS).meta({
  id: "Platform",
  description: "Target platform.",
});

export const FormatSchema = z.enum(FORMAT_IDS).meta({
  id: "Format",
  description: "Screen format of the web platform. Screenshots only: a format never has a status.",
});

export const EdgeTypeSchema = z.enum(EDGE_TYPE_IDS).meta({
  id: "EdgeType",
  description:
    "composes = structural hierarchy (flow↔view). calls = view/flow → api-endpoint, or api-endpoint → api-endpoint (endpoint fan-out to internal/external APIs). displays = view → data-model. queries = api-endpoint → data-model. covers = acceptance → view/flow (which surface the acceptance is proven on). supersedes = decision → decision. generates = decision → acceptance or option (what the decision produced). impacts = decision → flow/view/data-model/api-endpoint or stake (what the decision acts on). concerns = stake → flow/view/data-model/api-endpoint (the part of the anatomy the stake is about). addresses = option → stake, acceptance → stake or acceptance → option (what answers a stake).",
});

export const ValueTierSchema = z.enum(VALUE_TIER_IDS).meta({
  id: "ValueTier",
  description: "Bain value pyramid tier.",
});

export const ValueSchema = z.enum(VALUE_IDS).meta({
  id: "Value",
  description: "A Bain B2C Elements-of-Value element served by an acceptance (spec §3.2).",
});

export const DecisionStatusSchema = z.enum(DECISION_STATUS_IDS).meta({
  id: "DecisionStatus",
  description:
    "Decision nodes only: proposed → approved (agreed, not yet reality) → enacted (in effect); terminal: rejected, deprecated, superseded. Not a lifecycle status — the node's status field is kept in sync (proposed→discovery, approved→backlog, enacted→live, terminals→archived).",
});

export const StakeSpeciesSchema = z.enum(STAKE_SPECIES_IDS).meta({
  id: "StakeSpecies",
  description:
    "Stake nodes only: bug | friction | need (user-facing, weighed on the value pyramid) or requirement | risk | defect (quality, read against Kritik criteria).",
});

export const StakeProvenanceSchema = z.enum(STAKE_PROVENANCE_IDS).meta({
  id: "StakeProvenance",
  description:
    "Stake nodes only: observed (seen in the world; the default when absent) or anticipated (reasoned about ahead of it; never a bug or a friction).",
});

export const StakeCatalogSourceSchema = z.enum(STAKE_CATALOG_SOURCES).meta({
  id: "StakeCatalogSource",
  description: "Where a stake's catalog link points: kritik (a criterion id such as SAF-01) or values (a value id such as reduces-anxiety).",
});

export const StakeEvidenceVoiceSchema = z.enum(STAKE_EVIDENCE_VOICES).meta({
  id: "StakeEvidenceVoice",
  description: "Who voiced a piece of stake evidence: person (the one the signal came from), maintainer, or agent.",
});

export const StakeFeltSchema = z.enum(STAKE_FELT_IDS).meta({
  id: "StakeFelt",
  description:
    "Bug, friction and need stakes only: how the person feels it. expected (a must-be: a bug is always this), wanted (a performance) or delight (an attractive).",
});

export const StakeMattersSchema = z
  .union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
  .meta({
    id: "StakeMatters",
    description:
      "Bug, friction and need stakes only: how much addressing it matters to the person, 4 (most) to 1 (least). Worded per felt kind; never summed with a pyramid level or a Kritik criticality.",
  });

export const StakeFrequencySchema = z.enum(STAKE_FREQUENCY_IDS).meta({
  id: "StakeFrequency",
  description: "Bug, friction and need stakes only: how often the situation comes up for the person: rare, some or often. Shown beside mattering, never sorted by.",
});
