/**
 * Human-readable rendering of a single journal event — shared by the node
 * History section (`components/panels/NodeDetailPanel.tsx`) and the
 * project-level changelog view (`app/project/[id]/changelog/page.tsx`), so the
 * two read surfaces describe the same event the same way.
 *
 * Pure and presentation-only: it never touches the journal projections
 * themselves (`lib/utils/journal.ts`), only formats one already-selected
 * event for display.
 */

import type { LucideIcon } from "lucide-react";
import {
  ImageMinus,
  ImagePlus,
  CirclePlus,
  Pencil,
  ArrowRightLeft,
  Trash2,
  Link2,
  Unlink,
  Tag,
  Lightbulb,
  MessageSquareText,
  RefreshCw,
  Scale,
  Package,
  ClipboardCheck,
  TriangleAlert,
  CircleCheck,
  ShieldCheck,
  Radar,
} from "lucide-react";
import { isFormatId, VALUE_CONTRIBUTION_SET } from "@arkaik/schema";
import type { JournalEvent, Node } from "@/lib/data/types";
import { SPECIES } from "@/lib/config/species";
import { STATUSES } from "@/lib/config/statuses";
import { EDGE_TYPES } from "@/lib/config/edge-types";
import { DECISION_STATUSES } from "@/lib/config/decision-statuses";
import { slotLabel } from "@/lib/config/platforms";
import { PLATFORM_LABELS } from "@/components/graph/nodes/node-styles";
import { describeAuditCompleted } from "@/lib/utils/quality";

const SPECIES_LABEL: Record<string, string> = Object.fromEntries(SPECIES.map((s) => [s.id, s.label]));
const STATUS_LABEL: Record<string, string> = Object.fromEntries(STATUSES.map((s) => [s.id, s.label]));
const EDGE_TYPE_LABEL: Record<string, string> = Object.fromEntries(EDGE_TYPES.map((e) => [e.id, e.label]));
const DECISION_STATUS_LABEL: Record<string, string> = Object.fromEntries(
  DECISION_STATUSES.map((s) => [s.id, s.label]),
);
const PLATFORM_LABEL = PLATFORM_LABELS as Record<string, string>;
/** The built-in value set's element names, so a weighed row says "Saves time" and not `saves-time`. */
const VALUE_ELEMENT_NAME = new Map(VALUE_CONTRIBUTION_SET.criteria.map((criterion) => [criterion.id, criterion.name ?? criterion.id] as const));

const EVENT_ICONS: Record<string, LucideIcon> = {
  "node.created": CirclePlus,
  "node.updated": Pencil,
  "node.status_changed": ArrowRightLeft,
  "node.deleted": Trash2,
  "edge.added": Link2,
  "edge.removed": Unlink,
  "release.tagged": Tag,
  "idea.proposed": Lightbulb,
  "request.filed": MessageSquareText,
  "ref.added": Link2,
  "ref.removed": Unlink,
  "ref.status_changed": RefreshCw,
  "decision.status_changed": Scale,
  "deliverable.shipped": Package,
  "quality.audit.completed": ClipboardCheck,
  "quality.finding.opened": TriangleAlert,
  "quality.finding.resolved": CircleCheck,
  "quality.finding.accepted": ShieldCheck,
  "quality.signal.tripped": Radar,
  "weighing.assessment.recorded": Scale,
  "weighing.set.saved": Scale,
  "screenshot.recorded": ImagePlus,
  "screenshot.removed": ImageMinus,
};

export interface DescribedEvent {
  icon: LucideIcon;
  text: string;
  meta?: string;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Resolves a node id to its current title, falling back to the raw id (e.g. a deleted node). */
function resolveTitle(id: unknown, nodesById?: ReadonlyMap<string, Pick<Node, "title">>): string {
  const nodeId = str(id);
  if (nodeId === undefined) return "?";
  return nodesById?.get(nodeId)?.title ?? nodeId;
}

/**
 * The slot a `screenshot.*` event names: the platform, and its web format when
 * the event carries one. Both are read as stored, so an unknown format is shown
 * rather than dropped, and one that is not a word leaves the platform alone.
 */
function shotSlotName(event: JournalEvent): string {
  const platform = str(event.platform);
  if (!platform) return "?";
  const format = str(event.format);
  if (platform === "web" && isFormatId(format)) return slotLabel({ platform, format }, true);
  const where = PLATFORM_LABEL[platform] ?? platform;
  return format ? `${where} ${format}` : where;
}

/**
 * A signal's source kind as a reader sees it ("audit-finding" → "audit finding").
 * Undefined for a legacy request that carries none, so the row falls back to the
 * source name alone.
 */
export function signalKindLabel(kind: unknown): string | undefined {
  return typeof kind === "string" && kind !== "" ? kind.replace(/-/g, " ") : undefined;
}

export function describeJournalEvent(
  event: JournalEvent,
  nodesById?: ReadonlyMap<string, Pick<Node, "title">>,
): DescribedEvent {
  const icon = EVENT_ICONS[event.type] ?? Pencil;

  switch (event.type) {
    case "node.created": {
      const species = str(event.species);
      return {
        icon,
        text: `${resolveTitle(event.node_id, nodesById)} created`,
        meta: species ? SPECIES_LABEL[species] ?? species : undefined,
      };
    }
    case "node.updated": {
      const fields = Array.isArray(event.fields)
        ? event.fields.filter((f): f is string => typeof f === "string")
        : [];
      const from = str(event.from);
      const to = str(event.to);
      if (fields.length === 1 && fields[0] === "title" && from !== undefined && to !== undefined) {
        return { icon, text: `Title changed: "${from}" → "${to}"` };
      }
      return {
        icon,
        text: `${resolveTitle(event.node_id, nodesById)} updated`,
        meta: fields.length > 0 ? fields.join(", ") : undefined,
      };
    }
    case "node.status_changed": {
      const from = str(event.from);
      const to = str(event.to);
      const platform = str(event.platform);
      // The live door writes its evidence here (#424): a deploy URL, a store
      // build number. Shown where the move is, after the platform.
      const detail = str(event.detail);
      const meta = [platform ? PLATFORM_LABEL[platform] ?? platform : undefined, detail].filter(Boolean).join(" · ");
      return {
        icon,
        text: `${resolveTitle(event.node_id, nodesById)}: ${from ? STATUS_LABEL[from] ?? from : "?"} → ${to ? STATUS_LABEL[to] ?? to : "?"}`,
        meta: meta || undefined,
      };
    }
    case "decision.status_changed": {
      const from = str(event.from);
      const to = str(event.to);
      return {
        icon,
        text: `${resolveTitle(event.node_id, nodesById)}: ${from ? DECISION_STATUS_LABEL[from] ?? from : "?"} → ${to ? DECISION_STATUS_LABEL[to] ?? to : "?"}`,
        meta: "Decision",
      };
    }
    case "node.deleted":
      return { icon, text: `${resolveTitle(event.node_id, nodesById)} deleted` };
    case "edge.added": {
      const edgeType = str(event.edge_type);
      return {
        icon,
        text: `${resolveTitle(event.source_id, nodesById)} → ${resolveTitle(event.target_id, nodesById)}`,
        meta: edgeType ? EDGE_TYPE_LABEL[edgeType] ?? edgeType : undefined,
      };
    }
    case "edge.removed":
      return { icon, text: "Edge removed" };
    case "release.tagged": {
      const version = str(event.version) ?? "?";
      const platform = str(event.platform);
      return {
        icon,
        text: `Released ${version}`,
        meta: platform ? PLATFORM_LABEL[platform] ?? platform : undefined,
      };
    }
    case "deliverable.shipped":
      return {
        icon,
        text: `Shipped: ${str(event.title) ?? str(event.deliverable_id) ?? "?"}`,
        meta: str(event.summary),
      };
    case "idea.proposed":
      return { icon, text: `Idea: ${str(event.title) ?? "Untitled"}` };
    case "request.filed":
      return {
        icon,
        text: `Request: ${str(event.title) ?? "Untitled"}`,
        meta: [signalKindLabel(event.source_kind), str(event.source)].filter(Boolean).join(" · ") || undefined,
      };
    case "ref.added":
      return {
        icon,
        text: `${resolveTitle(event.node_id, nodesById)}: reference added`,
        meta: str(event.ref_type),
      };
    case "ref.removed":
      return { icon, text: `${resolveTitle(event.node_id, nodesById)}: reference removed` };
    case "ref.status_changed": {
      const from = str(event.from);
      const to = str(event.to) ?? "?";
      return {
        icon,
        text: `${resolveTitle(event.node_id, nodesById)}: reference ${from ? `${from} → ${to}` : to}`,
      };
    }
    case "quality.audit.completed":
      return { icon, ...describeAuditCompleted(event) };
    case "quality.finding.opened": {
      const severity = str(event.severity);
      const where = `${str(event.criterion_id) ?? "?"} on ${str(event.surface) ?? "?"}`;
      return { icon, text: str(event.title) ?? `Finding ${str(event.finding_id) ?? "?"} opened`, meta: severity ? `${severity} · ${where}` : where };
    }
    case "quality.finding.resolved": {
      const by = str(event.resolved_by);
      return { icon, text: `Finding ${str(event.finding_id) ?? "?"} resolved`, meta: by ? `by ${by}` : undefined };
    }
    case "quality.finding.accepted":
      return { icon, text: `Finding ${str(event.finding_id) ?? "?"} accepted as a risk`, meta: str(event.reason) };
    case "quality.signal.tripped": {
      const where = `${str(event.criterion_id) ?? "?"} on ${str(event.surface) ?? "?"}`;
      const commit = str(event.commit);
      return { icon, text: `Signal tripped: ${where}`, meta: [str(event.signal), commit ? `at ${commit.slice(0, 7)}` : undefined].filter(Boolean).join(" · ") };
    }
    case "weighing.assessment.recorded": {
      // A real minus, an explicit plus — the form's own spelling of a level.
      const level = typeof event.level === "number" ? (event.level > 0 ? `+${event.level}` : event.level < 0 ? `\u2212${-event.level}` : "0") : "?";
      const scorer = event.scorer as { kind?: unknown } | undefined;
      const criterion = str(event.criterion);
      // The event does not say what changed, so evidence is named whenever it came with the score: a row that only
      // re-states a level, or only adds the reasons, still reads as what it is.
      const withEvidence = typeof event.evidence === "string" && event.evidence.trim() !== "";
      return {
        icon,
        text: `${resolveTitle(event.subject, nodesById)}: ${criterion === undefined ? "?" : VALUE_ELEMENT_NAME.get(criterion) ?? criterion} weighed ${level}`,
        meta: [
          typeof scorer?.kind === "string" ? `by ${scorer.kind}` : undefined,
          typeof event.confidence === "number" ? `confidence ${event.confidence}` : undefined,
          withEvidence ? "with evidence" : undefined,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
    case "weighing.set.saved": {
      const set = event.set as { status?: unknown; criteria?: unknown[] } | undefined;
      const count = Array.isArray(set?.criteria) ? set.criteria.length : 0;
      return { icon, text: `Positioning saved: ${count} element${count === 1 ? "" : "s"}`, meta: set?.status === undefined || set.status === "active" ? "active" : "draft" };
    }
    case "screenshot.recorded": {
      const source = str(event.source);
      return {
        icon,
        text: `${resolveTitle(event.node_id, nodesById)}: ${shotSlotName(event)} screenshot recorded`,
        meta: source === "manual" ? "by hand" : source,
      };
    }
    case "screenshot.removed": {
      return { icon, text: `${resolveTitle(event.node_id, nodesById)}: ${shotSlotName(event)} screenshot removed` };
    }
    default:
      // Unknown type — forward-compatible: render the raw type rather than erroring.
      return { icon, text: event.type };
  }
}

/** `ts` formatted as a short date; falls back to the raw string if unparseable. */
export function formatEventDate(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return ts;
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/**
 * `ts` formatted as a date *and* a time; falls back to the raw string if
 * unparseable. For the places that have room to be exact — a hover card, a
 * detail panel — where the bare date beside a row is deliberately coarse.
 */
export function formatEventDateTime(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return ts;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
