/**
 * Screenshots as events (docs/superpowers/specs/2026-11-01-screenshot-events-design.md).
 *
 * The one decision every writer shares. {@link decideScreenshot} is the
 * function `applyOps` (mutate.ts) and the hosted door's planner
 * (lib/services/graph/screenshots.ts) call to apply, skip or refuse a
 * `record_screenshot` op; the planner runs it over a read snapshot to report
 * skips and refusals to its caller before the ops run. Two callers, one rule —
 * the reason this is not inlined in either.
 *
 * Deliberately **zod-free** (it imports only the plain id lists, never
 * `enums.ts`): `crossCheckJournal` reads the reducers below, and `validate.ts`
 * bundles that into the standalone validator.
 *
 * ## The ingest rule (spec § 4)
 * - a `manual` shot is always accepted and becomes current;
 * - a `ci` shot is accepted only if its `order` is at least the slot's
 *   `ci_order` watermark — a re-run or a rebase arriving late is a
 *   `stale_order` skip, never a late overwrite;
 * - the same value again is an `unchanged` skip, so a re-run writes nothing.
 *
 * ## Slots (docs/superpowers/specs/2026-12-20-web-screen-formats-design.md)
 * A *slot* is a platform, or one format (mobile, desktop) of `web`. Each slot
 * has its own value, provenance and CI watermark; a plain `web` slot and a
 * `web` format slot never share any of them.
 */

import type { Node } from "./bundle";
import { FORMAT_IDS, PLATFORM_IDS, isFormatId, type FormatId, type PlatformId } from "./ids";
import type { JournalEvent, ScreenshotForm, ScreenshotSource } from "./journal";
// products.ts imports only ./ids (values) and ./bundle (types), so this adds no cycle.
import { effectiveNodePlatforms, productWebFormats, type ProductDefinition } from "./products";
// The only value import. Never call it at module load: journal.ts will import this module back (cycle), and the CommonJS test loader only tolerates that for calls made inside functions.
import { orderEvents } from "./journal";

/** One place a screenshot lives: a platform, or (`web` only) one of its formats. `format: null` is the plain platform slot. */
export interface ShotSlot {
  platform: PlatformId;
  format: FormatId | null;
}

/** A slot as a map key: the platform id, or `web:<format>`. A plain slot keeps its platform id, so keys written before formats existed still hold. */
export type ShotSlotKey = PlatformId | `web:${FormatId}`;

function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === "string" && (PLATFORM_IDS as readonly string[]).includes(value);
}

export function slotKeyOf(slot: ShotSlot): ShotSlotKey {
  return slot.format === null ? slot.platform : (`web:${slot.format}` as const);
}

/** The slot a key names, or null for anything `slotKeyOf` cannot have produced. */
export function parseSlotKey(key: unknown): ShotSlot | null {
  if (typeof key !== "string") return null;
  if (isPlatformId(key)) return { platform: key, format: null };
  if (key.startsWith("web:")) {
    const format = key.slice("web:".length);
    if (isFormatId(format)) return { platform: "web", format };
  }
  return null;
}

/** The caller-supplied shape of a `record_screenshot` op, before any node is consulted. */
export interface ScreenshotInput {
  node_id: string;
  platform: PlatformId;
  /** One screen format of `web`; absent is the plain platform slot. Only `web` has formats. */
  format?: FormatId;
  source: ScreenshotSource;
  form: ScreenshotForm;
  /** The slot value: an `https://` URL, a relative path, or an image data URI — per `form`. */
  value: string;
  commit?: string;
  order?: number;
  detail?: string;
}

export type ScreenshotRefusalCode =
  | "node_not_found"
  | "not_shot_bearing"
  | "platform_not_applicable"
  | "format_not_applicable"
  | "invalid_screenshot";
export type ScreenshotSkipReason = "stale_order" | "unchanged";

export type ScreenshotDecision =
  | { kind: "apply" }
  | { kind: "skip"; reason: ScreenshotSkipReason }
  | { kind: "refuse"; code: ScreenshotRefusalCode; message: string };

/** Species that carry screenshots: a view is what people see, an acceptance is one of its render variants. */
export const SHOT_BEARING_SPECIES: readonly string[] = ["view", "acceptance"];

const HTTPS = /^https:\/\/\S+$/;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const IMAGE_DATA_URI = /^data:image\/[a-z0-9.+-]+[;,]/i;

/**
 * Whether `value` is a well-formed slot value for `form` (docs/spec/bundle-format.md § Asset Values).
 * A path is resolved against the bundle's directory, so it may not climb out of it, and a Windows drive path reads as a scheme and is refused.
 */
export function isValidScreenshotValue(form: ScreenshotForm, value: string): boolean {
  if (value === "" || /[\u0000-\u001f\u007f]/.test(value)) return false;
  switch (form) {
    case "url":
      return HTTPS.test(value);
    case "path":
      return !value.startsWith("/") && !HAS_SCHEME.test(value) && !/(^|\/)\.\.(\/|$)/.test(value);
    case "data":
      return IMAGE_DATA_URI.test(value);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The longest slice of a caller's string a refusal message quotes. */
const MAX_QUOTED_FORMAT_CHARS = 24;

/**
 * A short, never-throwing description of a value that is not a format id. The
 * route hands this unvalidated JSON, so the message quotes at most
 * {@link MAX_QUOTED_FORMAT_CHARS} characters of a string and names anything
 * structured by its kind alone (no serializing a huge or circular value).
 */
function describeBadFormat(value: unknown): string {
  if (typeof value === "string") {
    const quoted = JSON.stringify(value.slice(0, MAX_QUOTED_FORMAT_CHARS));
    return value.length > MAX_QUOTED_FORMAT_CHARS ? `${quoted.slice(0, -1)}…"` : quoted;
  }
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "object") return "an object";
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return `a ${typeof value}`;
}

/**
 * Whether `format` may name a slot of `platform`: absent (the plain platform
 * slot), or a known format of `web`. The one check both screenshot ops share.
 * The hosted route casts ops without checking their shape, so `format` is
 * `unknown` here: `null`, `"tablet"` and `"__proto__"` are all refused.
 */
export function formatRefusal(platform: PlatformId, format: unknown): { code: "format_not_applicable"; message: string } | null {
  if (format === undefined) return null;
  if (!isFormatId(format)) return { code: "format_not_applicable", message: `${describeBadFormat(format)} is not a screen format (mobile, desktop)` };
  if (platform !== "web") return { code: "format_not_applicable", message: `${platform} has no screen formats; only web does` };
  return null;
}

/**
 * The shared loose reader of a slot's value and CI watermark; a hand-edited
 * bundle cannot make it throw. A `format` reads the `web` format maps, so call
 * it only with a format `formatRefusal` accepted.
 */
export function readSlot(node: Pick<Node, "metadata">, platform: PlatformId, format?: FormatId): { value: string | undefined; ciOrder: number | undefined } {
  const md: Record<string, unknown> = isRecord(node.metadata) ? node.metadata : {};
  const rawShots = format === undefined ? md.platformScreenshots : md.webFormatScreenshots;
  const rawMetas = format === undefined ? md.platformScreenshotMeta : md.webFormatScreenshotMeta;
  const shots = isRecord(rawShots) ? rawShots : {};
  const metas = isRecord(rawMetas) ? rawMetas : {};
  const key = format ?? platform;
  const meta = isRecord(metas[key]) ? metas[key] : {};
  const rawValue = shots[key];
  const value = typeof rawValue === "string" ? rawValue : undefined;
  const rawOrder = meta.ci_order;
  const ciOrder = typeof rawOrder === "number" ? rawOrder : undefined;
  return { value, ciOrder };
}

// ---------------------------------------------------------------------------
// Which shots a view is expected to have, and which one stands for it
// ---------------------------------------------------------------------------

/**
 * `platforms` as slots: `web` becomes one slot per entry of `formats`, in
 * place, or stays the plain slot when `formats` is empty. Every other platform
 * is a plain slot. Order follows `platforms`, then `formats`.
 */
export function platformSlots(platforms: readonly PlatformId[], formats: readonly FormatId[]): ShotSlot[] {
  return platforms.flatMap((platform): ShotSlot[] =>
    platform === "web" && formats.length > 0
      ? formats.map((format) => ({ platform, format }))
      : [{ platform, format: null }],
  );
}

/**
 * The slots a node is expected to have a shot in under `product`: its
 * effective platforms, with `web` expanded into the product's formats. With no
 * product (or one that declares no formats) `web` is the single plain slot.
 */
export function shotSlotsOf(node: Pick<Node, "platforms">, product: ProductDefinition | null | undefined): ShotSlot[] {
  return platformSlots(effectiveNodePlatforms(node, product), productWebFormats(product));
}

/**
 * The shot stored in `slot`, or undefined for none: an empty string is no shot,
 * and a malformed map, a non-string value or an unknown key reads as none
 * rather than throwing (the metadata is hand-edited).
 */
export function shotAt(node: Pick<Node, "metadata">, slot: ShotSlot): string | undefined {
  const { value } = readSlot(node, slot.platform, slot.format ?? undefined);
  return value === undefined || value === "" ? undefined : value;
}

/** Every slot that holds a shot: plain platforms first (`PLATFORM_IDS` order), then formats (`FORMAT_IDS` order). Unknown keys are not slots. */
export function filledSlots(node: Pick<Node, "metadata">): ShotSlot[] {
  const slots: ShotSlot[] = [
    ...PLATFORM_IDS.map((platform): ShotSlot => ({ platform, format: null })),
    ...FORMAT_IDS.map((format): ShotSlot => ({ platform: "web", format })),
  ];
  return slots.filter((slot) => shotAt(node, slot) !== undefined);
}

/**
 * The slot whose shot stands for a view on a card: the first expected slot that
 * has one, else the first remaining stored shot (`filledSlots` order) — an unfiled
 * web shot, or one on a platform the product no longer lists. Undefined when
 * the view has none.
 *
 * The expected slots are tried in the order **the node declares its
 * platforms**, with `web` expanded in place (mobile, then desktop) — not in
 * `shotSlotsOf`'s `PLATFORM_IDS` order. A project with no formats therefore
 * keeps the cover it has always had: a view `["ios","web"]` with both shots
 * shows iOS. A repeated or malformed `platforms` array never throws: repeats
 * count at their first position and a non-array declares nothing.
 */
export function coverSlotOf(node: Pick<Node, "platforms" | "metadata">, product: ProductDefinition | null | undefined): ShotSlot | undefined {
  const declared: unknown[] = Array.isArray(node.platforms) ? node.platforms : [];
  const expected = effectiveNodePlatforms(node, product).sort((a, b) => declared.indexOf(a) - declared.indexOf(b));
  return [...platformSlots(expected, productWebFormats(product)), ...filledSlots(node)].find((slot) => shotAt(node, slot) !== undefined);
}

/** The shot in {@link coverSlotOf}'s slot: the picture a card shows. */
export function coverShotOf(node: Pick<Node, "platforms" | "metadata">, product: ProductDefinition | null | undefined): string | undefined {
  const slot = coverSlotOf(node, product);
  return slot && shotAt(node, slot);
}

/**
 * Decide one `record_screenshot` against the node it names. `node` is
 * `undefined` when the id matched nothing. Pure; never throws.
 */
export function decideScreenshot(node: Node | undefined, input: ScreenshotInput): ScreenshotDecision {
  if (!node) return { kind: "refuse", code: "node_not_found", message: `Node ${input.node_id} not found` };
  // Before anything reads a slot: a format that cannot name one is refused whatever else is wrong.
  const badFormat = formatRefusal(input.platform, input.format);
  if (badFormat) return { kind: "refuse", ...badFormat };
  if (!SHOT_BEARING_SPECIES.includes(node.species)) {
    return { kind: "refuse", code: "not_shot_bearing", message: `${node.id} is a ${node.species}; only views and acceptances carry screenshots` };
  }
  if (!node.platforms.includes(input.platform)) {
    return {
      kind: "refuse",
      code: "platform_not_applicable",
      message: `${input.platform} is not a platform of ${node.id} (${node.platforms.length > 0 ? `lists: ${node.platforms.join(", ")}` : "lists none"})`,
    };
  }
  if (!isValidScreenshotValue(input.form, input.value)) {
    return { kind: "refuse", code: "invalid_screenshot", message: `value is not a well-formed ${input.form} screenshot` };
  }
  if (input.source === "ci" && (typeof input.order !== "number" || !Number.isInteger(input.order) || input.order < 0)) {
    return { kind: "refuse", code: "invalid_screenshot", message: "a ci screenshot needs a non-negative integer order" };
  }
  const slot = readSlot(node, input.platform, input.format);
  if (input.source === "ci" && slot.ciOrder !== undefined && typeof input.order === "number" && input.order < slot.ciOrder) {
    return { kind: "skip", reason: "stale_order" };
  }
  if (slot.value === input.value) return { kind: "skip", reason: "unchanged" };
  return { kind: "apply" };
}

// ---------------------------------------------------------------------------
// History reducers
// ---------------------------------------------------------------------------

/**
 * The slot a `screenshot.*` event belongs to, or null when it belongs to none.
 * No `format` is the plain platform slot; a `format` that is unknown, or sits
 * on a platform other than `web`, names no slot, so every reducer skips it. So
 * does an event whose `platform` is not a known platform id, format or not.
 */
function eventSlotKey(ev: JournalEvent): ShotSlotKey | null {
  if (ev.type !== "screenshot.recorded" && ev.type !== "screenshot.removed") return null;
  if (typeof ev.node_id !== "string" || typeof ev.platform !== "string") return null;
  const format: unknown = ev.format;
  if (format === undefined) return isPlatformId(ev.platform) ? slotKeyOf({ platform: ev.platform, format: null }) : null;
  if (ev.platform !== "web" || !isFormatId(format)) return null;
  return slotKeyOf({ platform: "web", format });
}

/** Every `screenshot.*` event for one slot (a platform, or one format of `web`), in `(ts, id)` order. */
export function screenshotHistory(events: readonly JournalEvent[], nodeId: string, platform: PlatformId, format?: FormatId): JournalEvent[] {
  const key = slotKeyOf({ platform, format: format ?? null });
  return orderEvents(events.filter((ev) => ev.node_id === nodeId && eventSlotKey(ev) === key));
}

/**
 * The event that explains the slot's current value: the last
 * `screenshot.recorded` unless a `screenshot.removed` came after it, in which
 * case `null`. `undefined` when the journal says nothing about the slot (a
 * legacy shot written through `update_node`, or no shot at all).
 */
export function currentScreenshot(
  events: readonly JournalEvent[],
  nodeId: string,
  platform: PlatformId,
  format?: FormatId,
): JournalEvent | null | undefined {
  return reduceScreenshotSlots(orderEvents(events)).get(nodeId)?.get(slotKeyOf({ platform, format: format ?? null }));
}

/** Last screenshot event per (node, slot) over events already in (ts, id) order: the last `screenshot.recorded`, or `null` after a `screenshot.removed`. Slots the journal never mentions are absent, and an event that names no slot is skipped. */
export function reduceScreenshotSlots(ordered: readonly JournalEvent[]): Map<string, Map<ShotSlotKey, JournalEvent | null>> {
  const slots = new Map<string, Map<ShotSlotKey, JournalEvent | null>>();
  for (const ev of ordered) {
    const key = eventSlotKey(ev);
    if (key === null) continue;
    let bySlot = slots.get(ev.node_id as string);
    if (!bySlot) { bySlot = new Map(); slots.set(ev.node_id as string, bySlot); }
    bySlot.set(key, ev.type === "screenshot.removed" ? null : ev);
  }
  return slots;
}

// ---------------------------------------------------------------------------
// Upload sniffing (hosted storage, docs/superpowers/specs/2026-12-19-hosted-screenshot-storage-design.md)
// ---------------------------------------------------------------------------

/** The largest image the hosted upload route accepts: under Vercel's 4.5 MB body limit. */
export const MAX_SCREENSHOT_UPLOAD_BYTES = 4 * 1024 * 1024;

export type ScreenshotImageExt = "png" | "jpg" | "webp" | "gif";

const IMAGE_CONTENT_TYPES: Record<ScreenshotImageExt, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function bytesStartWith(bytes: Uint8Array, prefix: readonly number[], at = 0): boolean {
  if (bytes.length < at + prefix.length) return false;
  return prefix.every((b, i) => bytes[at + i] === b);
}

const asciiBytes = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/**
 * The image type the bytes themselves declare — PNG, JPEG, WebP or GIF — or
 * null for anything else, SVG included (it can carry script). The one check
 * the upload route enforces and the MCP server and CLI run on a local file
 * before its bytes leave the machine.
 */
export function sniffScreenshotImage(bytes: Uint8Array): { ext: ScreenshotImageExt; contentType: string } | null {
  let ext: ScreenshotImageExt | null = null;
  if (bytesStartWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ext = "png";
  else if (bytesStartWith(bytes, [0xff, 0xd8, 0xff])) ext = "jpg";
  else if (bytesStartWith(bytes, asciiBytes("RIFF")) && bytesStartWith(bytes, asciiBytes("WEBP"), 8)) ext = "webp";
  else if (bytesStartWith(bytes, asciiBytes("GIF87a")) || bytesStartWith(bytes, asciiBytes("GIF89a"))) ext = "gif";
  return ext === null ? null : { ext, contentType: IMAGE_CONTENT_TYPES[ext] };
}

/** The content type of an image extension the upload route stores under. */
export function screenshotImageContentType(ext: ScreenshotImageExt): string {
  return IMAGE_CONTENT_TYPES[ext];
}
