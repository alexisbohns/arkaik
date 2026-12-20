import {
  filledSlots,
  platformSlots,
  productWebFormats,
  readSlot,
  shotAt,
  slotKeyOf,
  type FormatId,
  type MutationOp,
  type Node,
  type NodeMetadata,
  type PlatformId,
  type PlatformScreenshotMeta,
  type ProductDefinition,
  type ScreenshotForm,
  type ShotSlot,
  type ShotSlotKey,
} from "@arkaik/schema";
import { slotLabel } from "@/lib/config/platforms";

type RecordOp = Extract<MutationOp, { op: "record_screenshot" }>;

/**
 * A screenshot write, as the op itself. The node panel hands a list of them up
 * unchanged and a surface forwards the list to ONE `applyMutations` call, so
 * the ops land or fail together, `decideScreenshot` decides once and the
 * journal gets its `screenshot.recorded` / `screenshot.removed` events — the
 * one thing a `platformScreenshots` patch through `update_node` never did.
 *
 * Derived from the schema's `MutationOp` rather than spelled out, so a field
 * added to either op reaches the panel's type without a second edit. A shot a
 * person hands over is `manual`; filing a CI shot under a format
 * ({@link fileShotOps}) keeps its CI provenance, whole or not at all.
 */
export type ScreenshotPanelOp =
  | (RecordOp & { source: "manual" })
  | (RecordOp & { source: "ci"; commit: string; order: number })
  | Extract<MutationOp, { op: "remove_screenshot" }>;

/** The web shot that has no format: the plain `web` slot. */
const PLAIN_WEB: ShotSlot = { platform: "web", format: null };

/** The asset form a stored value has. A legacy slot recorded none, and the three forms never overlap. */
function formOf(value: string): ScreenshotForm {
  if (/^data:/i.test(value)) return "data";
  return /^https:\/\//.test(value) ? "url" : "path";
}

/** The stored provenance of a slot, or undefined for none. Hand-edited metadata never throws. */
function shotMetaAt(node: Pick<Node, "metadata">, slot: ShotSlot): PlatformScreenshotMeta | undefined {
  const meta =
    slot.format === null
      ? node.metadata?.platformScreenshotMeta?.[slot.platform]
      : node.metadata?.webFormatScreenshotMeta?.[slot.format];
  return typeof meta === "object" && meta !== null ? meta : undefined;
}

/**
 * File the plain web shot under `format`: record it there with its own date and
 * provenance, then clear the plain slot. The two ops MUST go in one batch.
 * `null` when there is nothing to file or the target already holds a shot,
 * since filing never replaces a picture. That is judged on the client's copy of
 * the node: when someone else fills the same slot moments earlier, the filing
 * can still overwrite it (a URL shot stays in the journal).
 *
 * The shot stays `ci` only with its commit and order, and an order the target's
 * CI watermark does not already exceed. Otherwise it is refiled as `manual`,
 * which is never skipped as out of date — a skipped record followed by the
 * remove would delete the picture. Either can still be REFUSED (a legacy
 * `http://` value, a node that does not list `web`); a refusal throws, so the
 * whole batch fails and the picture stays where it was.
 */
export function fileShotOps(node: Node, format: FormatId): ScreenshotPanelOp[] | null {
  const value = shotAt(node, PLAIN_WEB);
  if (value === undefined || shotAt(node, { platform: "web", format }) !== undefined) return null;
  const meta = shotMetaAt(node, PLAIN_WEB);
  const { ciOrder: watermark = 0 } = readSlot(node, "web", format);
  const shot = {
    op: "record_screenshot" as const,
    node_id: node.id,
    platform: "web" as const,
    format,
    form: formOf(value),
    value,
  };
  // Absent, not `undefined`: a shot with no date gets the moment it is filed.
  const ts = meta?.ts ? { ts: meta.ts } : {};
  const record: ScreenshotPanelOp =
    meta?.source === "ci" && meta.commit && typeof meta.order === "number" && meta.order >= watermark
      ? { ...shot, source: "ci", commit: meta.commit, order: meta.order, ...ts }
      : { ...shot, source: "manual", ...ts };
  return [record, { op: "remove_screenshot", node_id: node.id, platform: "web" }];
}

const REFUSED = {
  record: "Could not save the screenshot",
  remove: "Could not remove the screenshot",
  file: "Could not set the screenshot's format",
} as const;

/**
 * Send one batch and answer whether it landed. A failure is told to `refuse` in
 * words, with the reason when there is one, and never thrown: the callers are
 * event handlers, where a rejection would reach nobody.
 */
export async function sendShotOps(
  action: keyof typeof REFUSED,
  ops: ScreenshotPanelOp[],
  send: (ops: ScreenshotPanelOp[]) => Promise<void> | void,
  refuse: (message: string) => void,
): Promise<boolean> {
  try {
    await send(ops);
    return true;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    refuse(reason ? `${REFUSED[action]}: ${reason}` : `${REFUSED[action]}.`);
    return false;
  }
}

/**
 * The `update_node` patch for a status or notes edit. `update_node` replaces
 * metadata wholesale, so the patch carries every other stored field through,
 * screenshots of every platform and format included: spread, never written,
 * because the ops above are the one writer of a screenshot.
 */
export function platformFieldsPatch(
  node: Pick<Node, "metadata">,
  fields: Pick<NodeMetadata, "platformStatuses" | "platformNotes">,
): { metadata: NodeMetadata } {
  return { metadata: { ...node.metadata, ...fields } };
}

export interface PanelShots {
  /** One per platform of the menu, `web` expanded into the product's formats. */
  slots: ShotSlot[];
  /** Every stored shot by slot, the ones outside `slots` included. */
  shots: Partial<Record<ShotSlotKey, string>>;
  screenshotMeta: Partial<Record<ShotSlotKey, PlatformScreenshotMeta>>;
  /** A web shot with no format, in a product that declares formats. */
  unfiled: string | undefined;
}

/**
 * What a node panel lists: `platforms` is the scope's menu and `product` the
 * one whose formats apply (`scopedProduct`). With no formats, plain web is an
 * ordinary slot and nothing is unfiled.
 */
export function panelShots(
  node: Pick<Node, "metadata">,
  platforms: readonly PlatformId[],
  product: ProductDefinition | null,
): PanelShots {
  const formats = productWebFormats(product);
  const shots: PanelShots["shots"] = {};
  const screenshotMeta: PanelShots["screenshotMeta"] = {};
  for (const slot of filledSlots(node)) {
    shots[slotKeyOf(slot)] = shotAt(node, slot);
    screenshotMeta[slotKeyOf(slot)] = shotMetaAt(node, slot);
  }
  return {
    slots: platformSlots(platforms, formats),
    shots,
    screenshotMeta,
    unfiled: formats.length > 0 ? shots.web : undefined,
  };
}

/**
 * The slots the preview dialog pages: the node's own platforms in its own
 * order, `web` expanded into the product's formats, then any other shot stored
 * on those platforms — one still unfiled, or in a format the product does not
 * declare. The dialog has always listed a platform the product leaves out, so
 * a format gets the same treatment.
 */
export function previewSlots(node: Pick<Node, "platforms" | "metadata">, product: ProductDefinition | null): ShotSlot[] {
  const expected = platformSlots(node.platforms, productWebFormats(product));
  const listed = new Set(expected.map(slotKeyOf));
  return [
    ...expected,
    ...filledSlots(node).filter((slot) => node.platforms.includes(slot.platform) && !listed.has(slotKeyOf(slot))),
  ];
}

/**
 * The accessible names of one slot's image and controls. A format is always
 * named, because its controls sit beside an identical set for the other one; a
 * plain slot names its platform only when others are in scope.
 */
export function shotControlNames(slot: ShotSlot, multiPlatform: boolean) {
  const label = slotLabel(slot, multiPlatform);
  if (slot.format !== null) {
    return {
      image: `${label} screenshot`,
      open: `Open the ${label} screenshot larger`,
      upload: `Upload ${label} screenshot`,
      url: `${label} screenshot URL`,
      remove: `Remove ${label} screenshot`,
    };
  }
  const suffix = multiPlatform ? ` for ${label}` : "";
  return {
    image: `Screenshot${suffix}`,
    open: `Open the screenshot${suffix} larger`,
    upload: `Upload a screenshot${suffix}`,
    url: `Screenshot URL${suffix}`,
    remove: "Remove screenshot",
  };
}

const UNFILED_NOUN = "screenshot with no format yet";

/**
 * How every surface words a web shot that has no format yet: the label over it,
 * the noun for running text, and the names of its image and controls (it has no
 * place to add one, so `upload` and `url` are never read).
 */
export const UNFILED_SHOT = {
  label: "No format yet",
  noun: UNFILED_NOUN,
  names: {
    ...shotControlNames(PLAIN_WEB, false),
    image: "Screenshot with no format yet",
    open: `Open the ${UNFILED_NOUN} larger`,
    remove: `Remove the ${UNFILED_NOUN}`,
  },
};

export interface ReadShot {
  key: ShotSlotKey;
  src: string;
  /** Shown over the image. Absent on a plain slot, whose row already names the platform. */
  name?: string;
  alt: string;
}

/**
 * One platform's shots for a read-only list, an unfiled one first. A plain slot
 * names its platform whenever the row does (`platformNamed`); a format names it
 * only when the scope has several, as the editable panel does.
 */
export function readShots(
  panel: PanelShots,
  platform: PlatformId,
  { platformNamed, multiPlatform }: { platformNamed: boolean; multiPlatform: boolean },
): ReadShot[] {
  const own = panel.slots.flatMap((slot): ReadShot[] => {
    const key = slotKeyOf(slot);
    const src = panel.shots[key];
    if (slot.platform !== platform || !src) return [];
    if (slot.format === null) return [{ key, src, alt: shotControlNames(slot, platformNamed).image }];
    return [{ key, src, name: slotLabel(slot, false), alt: shotControlNames(slot, multiPlatform).image }];
  });
  if (platform !== "web" || !panel.unfiled) return own;
  return [{ key: "web", src: panel.unfiled, name: UNFILED_SHOT.label, alt: UNFILED_SHOT.names.image }, ...own];
}

/**
 * The day a shot was taken, for a caption. Guarded: `ts` crosses a surface
 * boundary and a malformed one renders "Invalid Date" unless checked.
 */
export function formatShotDate(ts: string): string | undefined {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? undefined : date.toLocaleDateString();
}
