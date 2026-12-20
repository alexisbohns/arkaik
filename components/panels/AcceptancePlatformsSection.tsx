"use client";

import { useMemo, type CSSProperties } from "react";
import { slotKeyOf } from "@arkaik/schema";
import type { Edge, Node, PlatformStatusMap } from "@/lib/data/types";
import { slotLabel, type PlatformId } from "@/lib/config/platforms";
import type { StatusId } from "@/lib/config/statuses";
import { buildProductGraph, scopedProduct, type ProductScope } from "@/lib/utils/product-scope";
import type { PromiseMark } from "@/lib/utils/acceptances-model";
import { getEditablePlatformStatuses } from "@/lib/utils/platform-status";
import { PanelGroup } from "@/components/panels/PanelGroup";
import { PANEL_GUTTER } from "@/components/panels/PanelSection";
import { PlatformVariants } from "@/components/panels/PlatformVariants";
import { statusTone } from "@/components/panels/species-shape";
import { PromiseMarkGlyph } from "@/components/acceptances/kit";
import { PLATFORM_LABELS, STATUS_LABELS } from "@/components/graph/nodes/node-styles";
import { StatusSelectItems } from "@/components/layout/StatusSelectItems";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { panelShots, platformFieldsPatch, shotControlNames, type PanelShots, type ScreenshotPanelOp } from "@/lib/utils/screenshot-ops";
import { useAcceptancePanel } from "@/lib/hooks/useAcceptancePanel";
import { useScreenshotStaleness } from "@/lib/hooks/useScreenshotStaleness";
import { useShotWrites } from "@/lib/hooks/useShotWrites";

interface AcceptancePlatformsSectionProps {
  node: Node;
  scope: ProductScope;
  /** Absent on a read-only surface (the Changelog): the rows read, nothing is offered. */
  onUpdate?: (id: string, patch: Partial<Omit<Node, "id" | "project_id">>) => Promise<void> | void;
  /** Screenshot writes go through the op, never through `onUpdate` — see `NodeDetailPanel`. */
  onScreenshot?: (ops: ScreenshotPanelOp[]) => Promise<void> | void;
  allNodes?: Node[];
  allEdges?: Edge[];
}

type Row = { mark: PromiseMark; name: string; target: PlatformId | undefined };

/**
 * An acceptance's per-platform status, notes and screenshots — the region the
 * view's panel calls Platform Variants and a flow's calls a rollup, all one
 * name for one shelf.
 *
 * A quiet list: one row per platform in the arity rule's own marks (the model's
 * `marks`), the platform's glyph and its name, and its status — a select when
 * there is a save path, words when there is not. A promise that lags says how
 * many platforms are behind in the bar. Notes and screenshots keep the whole
 * `PlatformVariants` editor, folded below ("Notes and screenshots"); read-only,
 * the notes and shots that exist are plain text and an image — no controls.
 *
 * Status writes patch straight through, as `AcceptanceEditor` always did;
 * screenshots are recorded and removed as ops, so the journal sees them, and
 * read back off the node.
 */
export function AcceptancePlatformsSection({ node, scope, onUpdate, onScreenshot, allNodes, allEdges }: AcceptancePlatformsSectionProps) {
  const { promise, platforms } = useAcceptancePanel({ node, allNodes, allEdges, scope, readOnly: !onUpdate });
  const statuses: PlatformStatusMap = getEditablePlatformStatuses(node);
  // With the graph, an acceptance that stores no product answers to the one its
  // views belong to, so it offers that product's web formats under All products too.
  const panel = useMemo(() => {
    const graph = allNodes && allEdges ? buildProductGraph(allNodes, allEdges) : undefined;
    return panelShots(node, scope.platforms, scopedProduct(node, scope, graph));
  }, [allEdges, allNodes, node, scope]);
  const stale = useScreenshotStaleness(node, panel.screenshotMeta);
  const shotWrites = useShotWrites(node, onScreenshot);

  function patchPlatformFields(fields: Parameters<typeof platformFieldsPatch>[1]) {
    onUpdate?.(node.id, platformFieldsPatch(node, fields));
  }

  function setStatus(platform: PlatformId, value: StatusId | undefined) {
    const next = { ...statuses };
    if (value) next[platform] = value;
    else delete next[platform];
    patchPlatformFields({ platformStatuses: next });
  }

  const rows: Row[] = promise.marks.map((mark, i) => ({
    mark,
    // A single-status project has one mark and no platform in it: the first platform of the menu is the one the status belongs to.
    target: mark.platform ?? platforms[i] ?? platforms[0],
    name: mark.platform ? PLATFORM_LABELS[mark.platform] : "Status",
  }));
  const behind = promise.hasGap ? promise.lagging.length : 0;

  return (
    <PanelGroup title="Platforms" meta={behind > 0 ? <span className="kap-gap-chip">{behind} behind</span> : undefined}>
      <div className={PANEL_GUTTER}>
        <ul className="kap-qlist">
          {rows.map((row) => (
            <li key={row.name} className="kap-qrow" data-na={!row.mark.status || undefined}>
              <PromiseMarkGlyph mark={row.mark} size="md" />
              <span className="kap-qrow-name">{row.name}</span>
              {onUpdate ? (
                <StatusSelect row={row} explicit={statuses} multi={platforms.length > 1} onChange={setStatus} />
              ) : (
                <span className="kap-qrow-state">{row.mark.status ? STATUS_LABELS[row.mark.status] : "Does not apply"}</span>
              )}
            </li>
          ))}
        </ul>
        {onUpdate ? (
          <details className="kap-pdeck">
            <summary>Notes and screenshots</summary>
            <div className="kap-pdeck-body">
              {/* The scope's MENU, not `scopedPlatforms(node, scope)` — see
                  `PlatformVariantsSection`. Shape decisions read `scope.platforms`;
                  per-node facts read `scopedPlatforms`. */}
              <PlatformVariants
                platforms={scope.platforms}
                statuses={statuses}
                notes={node.metadata?.platformNotes}
                slots={panel.slots}
                shots={panel.shots}
                unfiled={panel.unfiled}
                screenshotMeta={panel.screenshotMeta}
                stale={stale}
                busy={shotWrites.busy}
                onStatusChange={setStatus}
                onNotesChange={(platform: PlatformId, value) =>
                  patchPlatformFields({ platformNotes: { ...node.metadata?.platformNotes, [platform]: value } })
                }
                onRecordScreenshot={shotWrites.onRecordScreenshot}
                onRemoveScreenshot={shotWrites.onRemoveScreenshot}
                onFileShot={shotWrites.onFileShot}
              />
            </div>
          </details>
        ) : (
          <ReadNotes node={node} rows={rows} panel={panel} />
        )}
      </div>
    </PanelGroup>
  );
}

/** One platform's status select — the same control the status deck carries. */
function StatusSelect({
  row,
  explicit,
  multi,
  onChange,
}: {
  row: Row;
  explicit: PlatformStatusMap;
  multi: boolean;
  onChange: (platform: PlatformId, value: StatusId | undefined) => void;
}) {
  const target = row.target;
  if (!target) return null;
  const current = row.mark.status ?? explicit[target];
  return (
    <Select value={current ?? ""} onValueChange={(v) => onChange(target, v === "unset" ? undefined : (v as StatusId))}>
      <SelectTrigger
        aria-label={`Status${multi ? ` for ${row.name}` : ""}`}
        data-np-status
        data-compact
        data-empty={!current || undefined}
        style={{ "--np-status-tone": statusTone(current) } as CSSProperties}
        className="w-auto"
      >
        <SelectValue placeholder="No status" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="unset">
          <span className="text-muted-foreground">No status</span>
        </SelectItem>
        <StatusSelectItems />
      </SelectContent>
    </Select>
  );
}

/**
 * Read-only notes and screenshots: text and images, no controls, nothing dead.
 * Every filled slot in the menu, a web shot with no format yet included.
 */
function ReadNotes({ node, rows, panel }: { node: Node; rows: Row[]; panel: PanelShots }) {
  const notes = (node.metadata?.platformNotes ?? {}) as Partial<Record<PlatformId, string>>;

  /** A platform's shots in the panel's order. A plain slot carries no name of its own: the row already says it. */
  function shotsOf(target: PlatformId, multi: boolean) {
    const own = panel.slots.flatMap((slot) => {
      const src = panel.shots[slotKeyOf(slot)];
      if (slot.platform !== target || !src) return [];
      const name = slot.format === null ? undefined : slotLabel(slot, false);
      return [{ key: slotKeyOf(slot), src, name, alt: shotControlNames(slot, multi).image }];
    });
    if (target !== "web" || !panel.unfiled) return own;
    return [{ key: "web" as const, src: panel.unfiled, name: "No format yet", alt: "Screenshot with no format yet" }, ...own];
  }

  const items = rows.flatMap((row) => {
    if (!row.target) return [];
    const shots = shotsOf(row.target, row.mark.platform !== undefined);
    return notes[row.target] || shots.length > 0 ? [{ target: row.target, name: row.name, shots }] : [];
  });
  if (items.length === 0) return null;
  return (
    <ul className="kap-pnotes" aria-label="Notes and screenshots">
      {items.map(({ target, name, shots }) => (
        <li key={target} className="kap-pnote">
          <span className="kap-pnote-name">{name}</span>
          {notes[target] && <p className="kap-pnote-text">{notes[target]}</p>}
          {shots.map((shot) => {
            // eslint-disable-next-line @next/next/no-img-element
            const image = <img key={shot.key} className="kap-pnote-shot" src={shot.src} alt={shot.alt} loading="lazy" />;
            return shot.name === undefined ? (
              image
            ) : (
              <figure key={shot.key} className="kap-pnote-figure">
                <figcaption className="np-pv-slot-name">{shot.name}</figcaption>
                {image}
              </figure>
            );
          })}
        </li>
      ))}
    </ul>
  );
}
