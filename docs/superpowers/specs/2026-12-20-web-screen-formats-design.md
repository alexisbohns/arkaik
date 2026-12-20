# Web screen formats: one platform, a mobile shot and a desktop shot

**Date:** 2026-12-20 · **Status:** approved 2026-12-20

## Problem

A view holds one screenshot per platform, and the platforms are `web`, `ios`
and `android`. A web app used on phones and computers therefore has one slot
for two pictures that look nothing alike.

La Source is the case that showed it. Both of its products, the game and the
admin, come from one React PWA. Its map declared the game as `ios` + `android`,
because that is where people play. The result is two near-identical captures per
view, no desktop capture at all, and a delivery split that does not exist: one
deploy ships every device at once.

The correct mapping is `web` for both products. Today it costs the
mobile/desktop distinction. This spec removes that cost.

## Goals / non-goals

- Goal: a web product can declare that it is captured on mobile, on desktop, or
  both, and each view keeps one current shot per declared format.
- Goal: status, parity and delivery stay per **platform**. A format never has a
  status.
- Goal: a project that declares no formats sees no change, in data or on screen.
- Goal: existing shots can be refiled under a format without losing their date
  or provenance, because the stale flag reads that date.
- Non-goal: tracking a feature as shipped on mobile but not on desktop. The
  acceptance's Gherkin says it ("Given a phone…").
- Non-goal: formats for `ios` and `android` (iPad, foldables), a tablet format,
  custom format names. Each can be added later without moving stored data.
- Non-goal: capturing screenshots, or resizing them.

## Approaches considered

1. **Formats on web captures (picked).** Additive, and confined to the code that
   reads or writes shots: 27 non-test files, against 90 that use platform ids.
2. **`mobile` and `desktop` as platforms.** A platform carries a delivery
   status, so each of La Source's 800-odd acceptances would gain a second
   status that one deploy always moves together, and Parity would report gaps
   nobody can close. The ids also overlap: an iOS app is mobile, so a project
   like Pebbles could not tell which of `web`, `mobile` and `ios` to use.
   This becomes the right answer if the two layouts ever ship separately.
3. **Nested slots, `platformScreenshots.web = { mobile, desktop }`.** The slot
   is a `string` in the published schema, so older CLIs, MCP servers and
   vendored validators would reject the whole bundle.
4. **One acceptance per format.** Works today, since acceptances bear shots, but
   it invents hundreds of promises to hold pictures.

## Decisions

### 1. A product declares its web formats

```ts
export const FORMAT_IDS = ["mobile", "desktop"] as const;
export type FormatId = (typeof FORMAT_IDS)[number];

interface ProductDefinition {
  // … unchanged
  /** The formats this product's web views are captured in. Absent or empty: one shot, no format. */
  web_formats?: FormatId[];
}
```

La Source becomes `platforms: ["web"], web_formats: ["mobile", "desktop"]` on
both products. Display order is always `FORMAT_IDS` order, whatever order was
stored, as platforms already do.

Like `platforms`, it is a **menu**: removing a format hides its shots and
deletes nothing. Formats need a declared product; a project with none keeps
today's behaviour.

### 2. Format shots live beside the platform slots

```ts
interface NodeMetadata {
  platformScreenshots?: PlatformScreenshotsMap;         // unchanged
  platformScreenshotMeta?: PlatformScreenshotMetaMap;   // unchanged
  webFormatScreenshots?: Partial<Record<FormatId, string>>;
  webFormatScreenshotMeta?: Partial<Record<FormatId, PlatformScreenshotMeta>>;
}
```

`platformScreenshots.web` keeps its meaning: the web shot **with no format**. It
is never a copy of a format shot, so there is nothing to keep in sync. Each
format slot has its own `ci_order` watermark. No `schema_version` bump: both
fields are optional.

In a product that declares formats, a leftover unformatted shot is *unfiled*.
The node panel offers to file it (§ 6); the Screens map does not count it as
filling a format.

### 3. Ops and events gain an optional `format`

`record_screenshot`, `remove_screenshot`, `screenshot.recorded` and
`screenshot.removed` take `format?: FormatId`. Absent means the platform slot,
exactly as today.

- `decideScreenshot` refuses `format` with a platform other than `web`, with a
  new code `format_not_applicable`. The rule needs no project, so `applyOps`
  and the door keep sharing one decision.
- A format outside the product's menu is accepted and earns a validator
  **warning**, the same posture as `product-platform-not-in-menu`.
- Every helper that reads a slot or its history takes the format too:
  `readSlot`, `screenshotHistory`, `currentScreenshot`, `reduceScreenshotSlots`.
  Reading the plain `web` slot's history MUST skip events that carry a format.
- `diffNodeUpdate` gives the new shot map the treatment `platformScreenshots`
  has: changed paths only (`metadata.webFormatScreenshots.mobile`), never the
  value.

### 4. One resolver answers "which shots"

`packages/schema/src/screenshots.ts` gains the only two functions surfaces use:

```ts
/** A place a shot can go: a platform, or one format of web. */
interface ShotSlot { platform: PlatformId; format: FormatId | null }

/** The slots a node is expected to fill, given its own product. */
shotSlotsOf(node, product): ShotSlot[]

/** The picture for a card: first filled expected slot, else any filled slot. */
coverShotOf(node, product): string | undefined
```

`shotSlotsOf` expands `web` into the product's formats, or returns the plain
`web` slot when there are none. These readers stop reaching into
`platformScreenshots`:

| Reader | Change |
|---|---|
| `ViewNode`, `journey-card-size` | `coverShotOf`; both must agree, or the layout reserves the wrong height |
| `coverage.ts` (`views-without-screenshot`) | Any filled slot counts, as today. Missing formats are the Screens map's job |
| `publik-preview.ts` | Also scans format shots; private assets still resolve to the placeholder |
| `pack --inline-assets` | Also inlines relative paths in `webFormatScreenshots` |
| `screenshot-data-uri-size` | Also checks format shots |
| `screenshot-untracked` | Compares per slot, formats included |

### 5. Screens map: the lens picks a slot

The map's columns become slots. In La Source the lens reads **Mobile · Desktop ·
Side by side**. In a project with `ios` and web formats it reads **Web mobile ·
Web desktop · iOS · Side by side**: the platform name appears only when more
than one platform is in scope.

- Cells are keyed by slot (`web:mobile`, `ios`), and the lens stores that key. A
  stored key the scope lacks falls back through `resolveLens`, as today.
- The lens shows from two **slots**, not two platforms.
- **Status belongs to the platform.** A view live on web is live in both cells.
  Strip counts ("2/3 live") count each view once per platform; gap counts (stale
  or missing shot) count each slot.
- Each shot is judged stale from its own date, against the same web events.
- Under "All products", a cell whose format the view's product does not declare
  is absent. The plain `web` column appears only if some web view in scope
  resolves to it: no product, or a product with no formats.
- The platform shortcut for web cycles through the web slots in view.

### 6. Node panel and preview

- `PlatformVariants` keeps **one** status and **one** notes field for web, with
  one labelled shot area per format beneath, side by side when there is room.
  The arity rule still counts platforms, so a web-only product shows no platform
  name.
- An unfiled shot appears above them as "No format yet", with **This is mobile**
  and **This is desktop**. The button sends one batch: `record_screenshot` with
  the format and the shot's original value, `source`, `commit`, `order` and
  `ts`, then `remove_screenshot` on the plain slot. If the target already holds
  a shot, the button is disabled: filing never replaces a picture. Today
  `onScreenshot` hands up a single `ScreenshotPanelOp`, always `manual`; it
  widens to a list of ops and to CI provenance, so both ops land atomically.
- `ShotPreviewDialog` pages slots instead of platforms, with earlier shots per
  slot.
- `ProductFormDialog` shows **Web formats** (Mobile, Desktop) when Web is
  checked. Unchecking Web clears the field on save.

Acceptances bear shots too and use the same component, so they get formats with
no separate design.

### 7. Doors and agents

| Surface | Change |
|---|---|
| `POST …/screenshots` | Entry gains `format?`; the batch uniqueness key becomes `(node_id, platform, format)`; new refusal `format_not_applicable` |
| `POST …/mutations` | No route change; the ops carry the field |
| `arkaik shot` | Manifest entries gain `format?`; the positional form gains `--format <id>` |
| MCP `record_screenshot`, `remove_screenshot` | `format` argument, enum `FORMAT_IDS` |
| `record-screenshots.yml` | None; it passes the manifest through |
| `arkaik` skill and schema reference | When to declare formats, and how to record one |

The door refuses unknown keys, so the app must be deployed before a CLI that
sends `format` is published.

### 8. Validation

All warnings:

| Rule | Fires when |
|---|---|
| `product-web-formats-without-web` | `web_formats` is non-empty and `platforms` lacks `web` |
| `screenshot-format-not-in-menu` | A format shot's format is not declared by the node's product, when that product is known |

An unknown format id is a shape fault for the parser, as an unknown platform is.

## Compatibility

- **Old bundle, new tools:** identical output. This is the main regression test.
- **New bundle, old tools:** format shots are invisible. An old validator reads a
  format event as one on the plain `web` slot and may emit a false
  `screenshot-untracked` **warning**, never an error. Repos that vendor
  `validate-bundle.js` should refresh it when they adopt formats.

## Moving La Source

Separate work in the La Source project, after this ships. It is the acceptance
test for the design.

1. Compare the hosted map with `docs/arkaik/bundle.json`. The repo copy holds no
   shots, so the captures exist only in the hosted project.
2. Set both products to `["web"]` with both formats, and fix their descriptions.
3. Set `platforms: ["web"]` on every node that lists `ios` or `android`: about
   1,100 in the repo copy of 2026-12-20. Any `platformStatuses` found on the
   hosted side are reconciled by hand first, since `ios` and `android` may
   disagree.
4. Refile shots, keeping `ts`: the game's `ios` to web mobile, the admin's `web`
   to web desktop.
5. Download the game's `android` shots, then clear those slots. History keeps
   the events, and stored objects are never deleted.

The gaps left are the real capture list: about 150 desktop screens for the game
and 23 mobile screens for the admin.

Within a batch, the `platforms` update comes before the `record_screenshot` for
the same node, because the op refuses a platform the node does not list. A
batch holds at most 500 ops.

## Known limits (accepted)

- Every web view in a product is expected in every declared format. A screen
  that truly exists on one device only shows as a permanent gap.
- Refiling stamps the journal event with today's date. The shot keeps its own
  date in `webFormatScreenshotMeta`, which is what the app reads.
- A refiled manual shot does not carry the old slot's CI watermark.
- "Filing never replaces a picture" is judged on the client's copy of the node.
  When someone else fills the same slot moments earlier, the filing can still
  overwrite it. When what landed there is a newer CI shot, a filing sent as `ci`
  is skipped as stale, but the remove that follows still clears the plain slot,
  so the unfiled picture is gone from the map. URL shots stay in the journal.

## Shipping

Four stacked parts:

1. **Schema.** Types, `format` on ops and events, the resolver, validation,
   `derive`, `pack`, generated artifacts, and the bundle-format, journal and
   graph-model docs.
2. **Doors and agents.** HTTP door, `arkaik shot`, MCP, skill text.
3. **Product form, panel, cards.** Declaring formats, recording, filing,
   preview, card covers.
4. **Screens map.** Slots as columns, lens, counts, inspector.

Parts 3 and 4 each carry a Lab Note. The npm packages are published after the
stack is deployed.

## Testing

- **Unchanged projects:** the seed bundles and the Screens map fixtures give the
  same model as before, with no product and with products lacking formats.
- **Decision:** format on `ios` refused; each slot skips `unchanged` and
  `stale_order` on its own; a CI shot on mobile leaves desktop's watermark alone.
- **History:** a mobile event never answers for the plain `web` slot, nor the
  reverse; `screenshot-untracked` is judged per slot.
- **Filing:** original `ts` and provenance kept, plain slot cleared, refused when
  the target is full, and a shot that was stale before is stale after.
- **Derive:** patching a data-URI format shot through `update_node` records the
  path and never the bytes.
- **Door, CLI, MCP:** `format` round-trips; mobile and desktop for one node fit
  in one batch; a duplicate slot is refused.
- **Screens map:** a live web view with only a mobile shot is one live platform
  and one gap; "All products" mixing products with and without formats; a stored
  `ios` lens on a web-only scope.
- **Panel:** one status with two shot areas; a reader without edit rights sees
  shots and no controls.

## Decided at review

A view cannot opt out of a format (no `web_formats` on the node). It stays out
until La Source shows how many single-device screens exist; adding it later
moves no stored data.
