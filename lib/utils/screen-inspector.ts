/**
 * The Screens map's quick inspector and touch reveal, as plain data
 * (docs/superpowers/specs/2026-11-11-screens-map-design.md § Interaction).
 *
 * Pure: no React, no DOM. The wall model (`screen-wall.ts`) has already
 * decided every state, stale reason and live proof; this module only words
 * them for the inspector, places the touch chips under a selected frame, and
 * says what a selection or a cold `?node=` load should put on screen.
 *
 * Every `@/` import here is listed in tests/app/load-screen-inspector.js. Add
 * one and that loader throws by name until its table learns it.
 */

import { parseSlotKey, type ShotSlotKey } from "@arkaik/schema";
import { platformLabel } from "@/lib/config/platforms";
import { STATUSES, type StatusId } from "@/lib/config/statuses";
import { formatShotDate } from "@/lib/utils/screenshot-ops";
import {
  cellWord,
  countScreen,
  frameIdsOf,
  slotKeyLabel,
  stripIdOf,
  wallSlotLabel,
  type PlatformCell,
  type ShotState,
  type Wall,
  type WallItem,
  type WallScreen,
  type WallTouch,
} from "@/lib/utils/screen-wall";
import {
  CHIP_MAX,
  HEADER_MIN_W,
  chipRects,
  frameViewport,
  type Rect,
  type WallBox,
  type WallLayout,
} from "@/lib/utils/screen-wall-layout";

/** How a row reads at a glance: a current live shot, a gap to fix, or nothing to act on. */
export type InspectorTone = "live" | "gap" | "quiet";

/** One slot's line in the inspector: a platform, or one format of web. Every string is ready to render; null means "leave the line out". */
export interface InspectorRow {
  slot: ShotSlotKey;
  /** "iOS"; "Mobile", or "Web mobile" with other platforms in scope. */
  slotLabel: string;
  state: ShotState;
  /** The side-by-side word (`cellWord`): "Live", "Stale", "No shot", "Unset", "Absent" or a status label. */
  word: string;
  tone: InspectorTone;
  /** The status label, only when the word does not already say it ("Stale" and "No shot" are both Live). */
  status: string | null;
  /** "Shot 03/11/2026 · From CI", "Shot … · Recorded by hand", "Legacy shot". */
  shot: string | null;
  /** The newest stale reason, its date, and "and N more". */
  stale: string | null;
  /** "Live from a deploy · <date> · <detail>", "Live, set by hand · <date>", "No record of how this went live". */
  proof: string | null;
}

const TONES: Record<ShotState, InspectorTone> = {
  "live-current": "live",
  "live-stale": "gap",
  "live-no-shot": "gap",
  "not-live": "quiet",
  absent: "quiet",
};

const SOURCE_WORDS: Record<"ci" | "manual" | "legacy", string> = {
  ci: "From CI",
  manual: "Recorded by hand",
  legacy: "Legacy shot",
};

function dateOf(ts: string | null | undefined): string | undefined {
  return ts ? formatShotDate(ts) : undefined;
}

function statusLabel(status: StatusId): string {
  return STATUSES.find((entry) => entry.id === status)?.label ?? status;
}

/** Who recorded the slot's shot and when; null when the slot is empty. */
export function shotLine(cell: PlatformCell): string | null {
  const shot = cell.shot;
  if (!shot) return null;
  const who = SOURCE_WORDS[shot.source ?? "legacy"];
  const date = dateOf(shot.ts);
  return date ? `Shot ${date} · ${who}` : who;
}

/** Why the shot may be stale: the newest reason (the model orders them newest first) and how many more. */
export function staleLine(cell: PlatformCell): string | null {
  const [newest, ...rest] = cell.staleBecause;
  if (!newest) return null;
  const date = dateOf(newest.ts);
  const head = date ? `${newest.label} · ${date}` : newest.label;
  return rest.length > 0 ? `${head} · and ${rest.length} more` : head;
}

/** How the platform went live, as far as the journal can tell; null when the cell is not live. */
export function proofLine(cell: PlatformCell): string | null {
  const proof = cell.proof;
  if (!proof) return null;
  if (proof.kind === "unknown") return "No record of how this went live";
  const date = dateOf(proof.ts);
  const parts = proof.kind === "deploy" ? ["Live from a deploy", date, proof.detail] : ["Live, set by hand", date];
  return parts.filter((part): part is string => typeof part === "string" && part.length > 0).join(" · ");
}

/**
 * One row per slot of the wall's menu, in `wall.slots` order; a slot with no
 * cell is left out. An absent row carries its word only: no
 * status, no shot, and (by the model) no stale reason or proof.
 */
export function inspectorRows(wall: Wall, screen: WallScreen): InspectorRow[] {
  const rows: InspectorRow[] = [];
  for (const slot of wall.slots) {
    const cell = screen.cells[slot];
    if (!cell) continue;
    const word = cellWord(cell);
    const label = cell.status ? statusLabel(cell.status) : null;
    rows.push({
      slot,
      slotLabel: wallSlotLabel(wall, slot),
      state: cell.state,
      word,
      tone: TONES[cell.state],
      status: cell.state !== "absent" && label !== null && label !== word ? label : null,
      // A slot the view does not keep has nothing to say about a shot it
      // may still hold from before: the word ("Absent") is the whole row.
      shot: cell.state === "absent" ? null : shotLine(cell),
      stale: staleLine(cell),
      proof: proofLine(cell),
    });
  }
  return rows;
}

/** The platform a slot belongs to, as words: status is the platform's, so a web format is live "on Web". */
export function slotPlatformLabel(slot: ShotSlotKey): string {
  return platformLabel(parseSlotKey(slot)?.platform ?? slot);
}

/** The two reasons that are about a format; the third names a platform. */
const FORMAT_ABSENCES = { "no-format": "not kept in this format", "by-format": "kept by format" } as const;

/** Why the view has no such screen, as words; a slot with no cell reads as off its platform. */
function absentPhrase(cell: PlatformCell | undefined): string {
  const reason = cell?.absence ?? "off-platform";
  return reason === "off-platform" ? "not on this platform" : FORMAT_ABSENCES[reason];
}

/** The absent ghost's title: "Not on iOS", "Not kept in this format", "Kept by format". */
export function absentTitle(slot: ShotSlotKey, cell: PlatformCell | undefined): string {
  const reason = cell?.absence ?? "off-platform";
  if (reason === "off-platform") return `Not on ${slotPlatformLabel(slot)}`;
  const phrase = FORMAT_ABSENCES[reason];
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

function rowWord(cell: PlatformCell | undefined): string {
  if (!cell) return absentPhrase(cell);
  switch (cell.state) {
    case "absent":
      return absentPhrase(cell);
    case "live-current":
      return "live";
    case "live-stale":
      return "stale";
    case "live-no-shot":
      return "live, no shot yet";
    case "not-live":
      return cell.status === null ? "no status" : cellWord(cell).toLowerCase();
  }
}

/** One side-by-side row as the frame's accessible name reads it: "Desktop: live, no shot yet." */
export function spokenRow(slot: ShotSlotKey, cell: PlatformCell | undefined, multiPlatform: boolean): string {
  return `${slotKeyLabel(slot, multiPlatform)}: ${rowWord(cell)}.`;
}

function cellPhrase(cell: PlatformCell | undefined): string {
  if (!cell || cell.state === "absent") return absentPhrase(cell);
  const date = dateOf(cell.shot?.ts);
  const dated = (text: string) => (date ? `${text}, ${date}` : text);
  if (cell.state === "live-current") return dated("live, shot current");
  if (cell.state === "live-stale") return dated("live, shot may be stale");
  if (cell.state === "live-no-shot") return "live, no shot yet";
  const status = cell.status === null ? "no status" : statusLabel(cell.status).toLowerCase();
  return cell.shot ? `${status}, has a shot` : status;
}

/** A lone slot's reading, for the frame's accessible name: "iOS: live, shot current, 11/3/2026". No full stop: a date may end in one. */
export function spokenCell(slot: ShotSlotKey, cell: PlatformCell | undefined, multiPlatform: boolean): string {
  return `${slotKeyLabel(slot, multiPlatform)}: ${cellPhrase(cell)}`;
}

/** A side-by-side frame's caption, in the strip header's grammar: "2/3 live · 1 stale". Live counts platforms, shots count slots (`countScreen`). */
export function screenStateLine(screen: WallScreen, slots: readonly ShotSlotKey[]): string {
  const { on, live, stale, noShot } = countScreen(screen, slots);
  return `${live.length}/${on.length} live` + (stale > 0 ? ` · ${stale} stale` : "") + (noShot > 0 ? ` · ${noShot} without a shot` : "");
}

export interface StripLink {
  stripId: string;
  title: string;
}

/** The strip the frame was selected in, and the view's other strips in strip order ("Also in …"). */
export function stripLinks(wall: Wall, screen: WallScreen, stripId: string): { current: StripLink | null; also: StripLink[] } {
  const titles = new Map(wall.strips.map((strip) => [strip.id, strip.title]));
  const link = (id: string): StripLink | null => {
    const title = titles.get(id);
    return title === undefined ? null : { stripId: id, title };
  };
  return {
    current: link(stripId),
    also: screen.stripIds
      .filter((id) => id !== stripId)
      .map(link)
      .filter((entry): entry is StripLink => entry !== null),
  };
}

/** The view's first frame in a strip, or null when the strip does not list it. */
export function frameInStrip(wall: Wall, stripId: string, viewId: string): string | null {
  const strip = wall.strips.find((entry) => entry.id === stripId);
  const frame = strip?.items.find(
    (item): item is Extract<WallItem, { kind: "frame" }> => item.kind === "frame" && item.viewId === viewId,
  );
  return frame ? frame.id : null;
}

/** A selection, structurally. `WallSelection` (components/graph/nodes/wall-node-data.ts) satisfies it. */
export interface InspectorSelection {
  frameId: string;
  viewId: string;
  stripId: string;
}

/** The layout box of a frame, or null when the id is not a frame on this layout. */
export function frameBoxOf(layout: WallLayout, frameId: string): WallBox | null {
  return layout.boxes.find((box) => box.kind === "frame" && box.id === frameId) ?? null;
}

/**
 * Gaps only: whether a frame fades. `kept` is the set of views that are gaps
 * (null with gaps only off). A non-gap frame fades to 15% and greyscale —
 * unless it is the selected frame: the selection's ring, chips and inspector
 * belong to it, and fading it would leave them pointing at a ghost once focus
 * moves to the inspector. Selection is by frame, so the same view in another
 * strip still fades.
 */
export function frameDimmed(
  kept: ReadonlySet<string> | null,
  viewId: string,
  frameId: string,
  selection: { frameId: string } | null,
): boolean {
  return kept !== null && !kept.has(viewId) && selection?.frameId !== frameId;
}

/** The key of the "+N more" chip and its edge, in place of a node id. */
export const MORE_CHIP_KEY = "more";

/** `chip:<frameId>:<nodeId>`, or `chip:<frameId>:more`. */
export function chipIdOf(frameId: string, key: string): string {
  return `chip:${frameId}:${key}`;
}

/** `touch:<frameId>:<nodeId>`, or `touch:<frameId>:more`. */
export function touchEdgeIdOf(frameId: string, key: string): string {
  return `touch:${frameId}:${key}`;
}

export type PlannedChip =
  | { id: string; kind: "touch"; rect: Rect; touch: WallTouch }
  | { id: string; kind: "more"; rect: Rect; count: number };

export interface PlannedTouchEdge {
  id: string;
  /** The frame. */
  source: string;
  /** The chip. */
  target: string;
}

export interface ChipPlan {
  chips: PlannedChip[];
  edges: PlannedTouchEdge[];
  /** The frame box and every chip: what a selection frames. */
  bounds: Rect;
}

function unionRects(rects: readonly Rect[]): Rect {
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The touch edges' trunk: one source point on the frame's bottom edge, this
 * far in from its left corner. Every edge runs straight down from it and turns
 * right into its chip, so the edges read as one tidy tree.
 */
export const TOUCH_TRUNK_X = 16;
/** How far the chip column's left edge sits right of the trunk: each chip's horizontal stub. */
export const TOUCH_STUB = 12;

/**
 * The touch chips under a selected frame: the first `CHIP_MAX` touches in the
 * model's order (endpoints, then models, each by title), then one "+N more"
 * chip when there are more. Rects come from `chipRects`, moved right so the
 * column starts `TOUCH_STUB` clear of the trunk at `TOUCH_TRUNK_X`; one edge
 * per chip.
 */
export function planChips(frame: WallBox, touches: readonly WallTouch[]): ChipPlan {
  const overflow = touches.length > CHIP_MAX;
  const shown = overflow ? touches.slice(0, CHIP_MAX) : touches;
  const rects = chipRects(frame, shown.length + (overflow ? 1 : 0)).map((rect) => ({
    ...rect,
    x: rect.x + TOUCH_TRUNK_X + TOUCH_STUB,
  }));
  const chips: PlannedChip[] = shown.map((touch, index) => ({
    id: chipIdOf(frame.id, touch.nodeId),
    kind: "touch",
    rect: rects[index],
    touch,
  }));
  if (overflow) {
    chips.push({ id: chipIdOf(frame.id, MORE_CHIP_KEY), kind: "more", rect: rects[shown.length], count: touches.length - CHIP_MAX });
  }
  const edges = chips.map((chip) => ({
    id: touchEdgeIdOf(frame.id, chip.kind === "touch" ? chip.touch.nodeId : MORE_CHIP_KEY),
    source: frame.id,
    target: chip.id,
  }));
  return { chips, edges, bounds: unionRects([frame, ...rects]) };
}

/** The inspector card's width and its gap to the canvas edge, in px (`w-80`, `right-3` plus a margin). */
export const INSPECTOR_W = 320;
export const INSPECTOR_GAP = 16;

/**
 * What a selection's camera request frames: the frame box and its chip column,
 * widened on the right by the inspector's width so that, at zoom 1, the card
 * sits beside the frame instead of over it. Null when the frame is not laid out.
 */
export function selectionRect(wall: Wall, layout: WallLayout, frameId: string, viewId: string): Rect | null {
  const frame = frameBoxOf(layout, frameId);
  if (!frame) return null;
  const { bounds } = planChips(frame, wall.screens.get(viewId)?.touches ?? []);
  return { ...bounds, width: bounds.width + INSPECTOR_GAP + INSPECTOR_W };
}

/**
 * Below this canvas width the inspector is a bottom sheet, not a card beside
 * the frame: `ScreenInspector`'s `@max-[40rem]` container queries (Tailwind
 * needs the literal there; tests/app/screen-inspector.test.js holds every
 * query in that file to this value). The canvas fills the `@container` the
 * queries resolve against, so the camera compares the canvas width with it.
 */
export const INSPECTOR_SHEET_REM = 40;
export const INSPECTOR_SHEET_BELOW = INSPECTOR_SHEET_REM * 16;
/** The sheet's maximum height, as a fraction of the cell (`@max-[40rem]:max-h-[50%]`); it sits on the bar's inset. */
export const INSPECTOR_SHEET_MAX_H = 0.5;

/** The frame and its chip column: what a selection shows, before any room for the inspector. */
export function selectionBounds(wall: Wall, layout: WallLayout, frameId: string, viewId: string): Rect | null {
  const frame = frameBoxOf(layout, frameId);
  if (!frame) return null;
  return planChips(frame, wall.screens.get(viewId)?.touches ?? []).bounds;
}

/** A strip header's title area: its left end, `HEADER_MIN_W` wide at most. The header's box id is the strip id. */
export function stripTitleRect(layout: WallLayout, stripId: string): Rect | null {
  const header = layout.boxes.find((box) => box.kind === "header" && box.id === stripId);
  if (!header) return null;
  return { x: header.x, y: header.y, width: Math.min(header.width, HEADER_MIN_W), height: header.height };
}

export interface SelectionFraming {
  padding: number;
  /** The bottom bar's height plus its gap; the sheet sits on it. */
  barInset: number;
  minZoom: number;
  maxZoom: number;
  /** Whether the inspector is shown (no panel open). */
  inspector: boolean;
  /** "Also in" only: the target strip's title area, joined to the rect when the zoom limits allow. */
  header?: Rect | null;
}

/**
 * The selection camera for the canvas size it runs at. With the inspector
 * beside the frame (a canvas at least `INSPECTOR_SHEET_BELOW` wide), the rect
 * is framed in the canvas less the card and its gap, in screen px — so the
 * card sits beside the frame at any zoom (`selectionRect`'s flow-unit widening
 * holds only at zoom 1). With the inspector a bottom sheet, no width is
 * reserved: the sheet's maximum height is kept clear
 * above the bar instead, so the frame is framed in the space above it. With
 * no inspector (a panel is open), neither. A `header` (the strip's title area)
 * joins the rect only if the joined rect still fits at `minZoom`; otherwise
 * it is left out, and the frame and its chips are framed as usual.
 */
export function selectionViewport(
  bounds: Rect,
  size: { width: number; height: number },
  options: SelectionFraming,
): { x: number; y: number; zoom: number } {
  const { padding, barInset, minZoom, maxZoom, inspector, header } = options;
  const sheet = inspector && size.width < INSPECTOR_SHEET_BELOW;
  const beside = inspector && !sheet;
  const bottomInset = sheet ? barInset + size.height * INSPECTOR_SHEET_MAX_H : barInset;
  // The card is INSPECTOR_W screen px at any zoom, so its room comes off the
  // canvas, not onto the rect: widening the rect in flow units would shrink
  // with the zoom and let the card cover the frame's right edge below zoom 1.
  const area = beside ? { width: size.width - INSPECTOR_GAP - INSPECTOR_W, height: size.height } : size;
  const frameOptions = { padding, bottomInset, minZoom, maxZoom };

  if (header) {
    const joined = unionRects([bounds, header]);
    const fit = Math.min(
      (area.width - 2 * padding) / joined.width,
      (area.height - 2 * padding - bottomInset) / joined.height,
    );
    if (fit >= minZoom) return frameViewport(joined, area, frameOptions);
  }
  return frameViewport(bounds, area, frameOptions);
}

export type ColdLoadTarget =
  | { kind: "frame"; selection: InspectorSelection; rect: Rect }
  | { kind: "strip"; stripId: string; rect: Rect };

/**
 * What a cold load addressing `?node=` frames: a view's first frame in strip
 * order (selected), or a flow's strip. Null when the id is absent or not on
 * the wall, and the controller keeps its default (the opening camera).
 */
export function coldLoadTarget(wall: Wall, layout: WallLayout, nodeId: string | null): ColdLoadTarget | null {
  if (!nodeId) return null;
  const [frameId] = frameIdsOf(wall, nodeId);
  if (frameId !== undefined) {
    const frame = frameBoxOf(layout, frameId);
    const rect = selectionRect(wall, layout, frameId, nodeId);
    if (frame && rect) return { kind: "frame", selection: { frameId, viewId: nodeId, stripId: frame.stripId }, rect };
  }
  const stripId = stripIdOf(nodeId);
  const rect = layout.strips.get(stripId);
  return rect ? { kind: "strip", stripId, rect } : null;
}
