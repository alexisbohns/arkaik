# Web screen formats Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A web product can hold one mobile and one desktop screenshot per view, while status stays per platform.

**Architecture:** A *slot* is a platform, or one format of `web`. `@arkaik/schema` owns slots: their keys, storage, ingest decision and history. Doors and agents pass a `format` through; the panel and the Screens map iterate slots where they iterated platforms, and keep iterating platforms for status.

**Tech Stack:** TypeScript, zod, Next.js 16, React Flow, plain-Node tests that transpile on the fly (`tests/**/load-*.js`).

**Spec:** `docs/superpowers/specs/2026-12-20-web-screen-formats-design.md`

## Global Constraints

- `FORMAT_IDS = ["mobile", "desktop"]`, always displayed in that order. Labels: `Mobile`, `Desktop`.
- Formats exist on `web` only. A format never has a status.
- `platformScreenshots` keeps its type and meaning. Format shots live in `metadata.webFormatScreenshots` and `metadata.webFormatScreenshotMeta`.
- A project with no `web_formats` behaves exactly as before. Existing tests pass **unedited**, except where a task renames a wall field.
- No `schema_version` bump. New validator rules are warnings.
- Events never carry image bytes.
- `PLATFORM_IDS` does not change.
- Every part passes `npm run lint`, `npx tsc --noEmit`, `npm run build`, and `npm run generate` with a clean diff.

## Review Focus

- The mutations route casts ops without checking shape, so `format: "tablet"` or `"__proto__"` can reach `applyOps`: refused, nothing written. (Task 2)
- A notes or status edit on a node with format shots keeps them, because `update_node` replaces metadata wholesale. (Task 7)
- Mobile and desktop shots of one view never share a measured shape or a load failure. (Task 10)
- An acceptance that stores no product but covers a game view shows the game's formats, under "All products" too. (Task 6)
- A stored lens the scope lacks (`ios`, or `web` once formats are on) falls back to a real slot. (Task 9)

## Shipping

One stack, four branches: `web-formats-1-schema`, `-2-doors`, `-3-panel`, `-4-screens`. Use the `gh-stack` skill. Parts 1 and 2 take the `no-lab-note` label; 3 and 4 carry a Lab Note. Deploy the app before publishing the npm packages: the old door refuses `format` as an unknown key.

---

## Part 1: schema

### Task 1: formats, product menu, storage

**Files:**
- Modify: `packages/schema/src/ids.ts`, `enums.ts`, `products.ts`, `bundle.ts`, `index.ts`, `validate.ts`
- Modify: `scripts/generate/build-types-block.js` (emit the `FormatId` alias)
- Test: `tests/schema/products.test.js`, `tests/schema/screenshot-size.test.js`

**Interfaces, Produces:**
- `FORMAT_IDS`, `type FormatId`, `isFormatId(value: unknown): value is FormatId`, `FormatSchema`
- `ProductDefinition.web_formats?: FormatId[]`
- `productWebFormats(product: ProductDefinition | null | undefined): FormatId[]`: known ids only, deduplicated, `FORMAT_IDS` order; `[]` when the product's platforms lack `web`
- `NodeMetadata.webFormatScreenshots?: Partial<Record<FormatId, string>>`, `NodeMetadata.webFormatScreenshotMeta?: Partial<Record<FormatId, PlatformScreenshotMeta>>`

- [ ] **Step 1: Write failing tests**
  - `productWebFormats({ id, title, platforms: ["web"], web_formats: ["desktop", "mobile", "desktop"] })` is `["mobile", "desktop"]`; with `platforms: ["ios"]`, a non-array `web_formats`, or `null`, it is `[]`.
  - `parseBundle` round-trips both metadata fields and `web_formats`, and rejects `web_formats: ["tablet"]`.
  - `validateBundle` warns `product-web-formats-without-web` for `platforms: ["ios"], web_formats: ["mobile"]`.
  - It warns `screenshot-format-not-in-menu` for a view in product `jeu` (`web_formats: ["mobile"]`) holding a desktop shot. It stays silent when the view names no product. `valid` is `true` in every case.
  - A `data:` format shot above 2 MB warns `screenshot-data-uri-size` at `metadata.webFormatScreenshots`.
- [ ] **Step 2:** Run `npm run test:products && npm run test:screenshot-size`. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep `validate.ts` and `products.ts` zod-free.
- [ ] **Step 4:** Run both again, plus `npm run test:schema`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(schema): products declare web formats, views store a shot per format`.

### Task 2: slots in ops, events and history

**Files:**
- Modify: `packages/schema/src/screenshots.ts`, `mutate.ts`, `journal.ts`, `derive.ts`
- Test: `tests/schema/screenshots.test.js`, `tests/data/emit-events.test.js`

**Interfaces, Produces:**
- `interface ShotSlot { platform: PlatformId; format: FormatId | null }`
- `type ShotSlotKey = PlatformId | \`web:${FormatId}\``
- `slotKeyOf(slot: ShotSlot): ShotSlotKey`, `parseSlotKey(key: unknown): ShotSlot | null`
- `ScreenshotInput.format?`, and `format?: FormatId` on `remove_screenshot`, `ScreenshotRecordedEvent`, `ScreenshotRemovedEvent`
- `ScreenshotRefusalCode` and `MutationErrorCode` gain `"format_not_applicable"`
- `readSlot(node, platform, format?)`, `screenshotHistory(events, nodeId, platform, format?)`, `currentScreenshot(events, nodeId, platform, format?)`
- `reduceScreenshotSlots` keeps its shape; the inner key becomes `ShotSlotKey`. Plain slots keep their platform id as key, so existing callers hold.

- [ ] **Step 1: Write failing tests**
  - `decideScreenshot` with `platform: "ios", format: "mobile"`, and with `platform: "web"` and `format` of `"tablet"` or `"__proto__"`: each refused as `format_not_applicable`.
  - `applyOps` throws that code for the same inputs on both ops.
  - Recording web mobile writes `webFormatScreenshots.mobile` and its meta, leaves `platformScreenshots` untouched, and emits `screenshot.recorded` with `format: "mobile"`. With no format, the event has no `format` key.
  - CI order 10 on mobile, then CI order 5 on desktop: both apply. CI order 5 on mobile: skipped as `stale_order`.
  - Removing mobile clears only mobile and keeps its `ci_order`.
  - `currentScreenshot(events, id, "web")` ignores a later mobile event, and `(…, "web", "mobile")` ignores a later plain one.
  - `crossCheckJournal` warns `screenshot-untracked` at `webFormatScreenshots.mobile` when only that slot disagrees.
  - `update_node` patching a data-URI format shot gives `node.updated.fields = ["metadata.webFormatScreenshots.mobile"]`, and the serialized event contains no `data:`.
- [ ] **Step 2:** Run `npm run test:screenshots && npm run test:emit-events`. Expected: FAIL.
- [ ] **Step 3:** Implement. Check the format before any slot read. Treat an event whose stored `format` is unknown as belonging to no slot.
- [ ] **Step 4:** Run both, plus `npm run test:mutate && npm run test:journal`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(schema): record and remove a screenshot for one web format`.

### Task 3: the resolver, and `pack`

**Files:**
- Modify: `packages/schema/src/screenshots.ts`, `index.ts`, `packages/cli/src/commands/pack.ts`
- Test: `tests/schema/screenshots.test.js`, `tests/cli/pack-open.test.js`

**Interfaces, Produces:**
- `platformSlots(platforms: readonly PlatformId[], formats: readonly FormatId[]): ShotSlot[]`: replaces `web` by one slot per format, or keeps the plain slot when `formats` is empty
- `shotSlotsOf(node: Pick<Node, "platforms">, product: ProductDefinition | null | undefined): ShotSlot[]`: `platformSlots(effectiveNodePlatforms(node, product), productWebFormats(product))`
- `shotAt(node: Pick<Node, "metadata">, slot: ShotSlot): string | undefined` (an empty string is `undefined`)
- `filledSlots(node: Pick<Node, "metadata">): ShotSlot[]`: stored shots, plain platforms first, then formats
- `coverShotOf(node: Pick<Node, "platforms" | "metadata">, product): string | undefined`

- [ ] **Step 1: Write failing tests**
  - `shotSlotsOf` on `["web", "ios"]` with both formats gives keys `web:mobile, web:desktop, ios`; with no product, `web, ios`.
  - `coverShotOf` prefers mobile, then desktop; falls back to an unfiled web shot, then to a shot on a platform outside the menu; is `undefined` with none.
  - `pack --inline-assets` turns a relative `webFormatScreenshots.desktop` path into a `data:` URI and reports a missing file as `V-x/web:desktop`.
- [ ] **Step 2:** Run `npm run test:screenshots && npm run test:cli`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run both. Expected: PASS.
- [ ] **Step 5:** Commit `feat(schema): one resolver says which shots a view is expected to have`.

### Task 4: normative docs and generated artifacts

**Files:**
- Modify: `docs/spec/bundle-format.md` (§ Products, § Asset Values), `docs/spec/journal.md` (both event rows, the cross-check paragraph), `docs/graph-model.md` (§ Platforms: slot versus platform)
- Regenerate: whatever `npm run generate` writes

- [ ] **Step 1:** Update the three docs with spec decisions 1, 2, 3 and 8.
- [ ] **Step 2:** Run `npm run generate`. `FormatId` and both metadata fields must appear in `docs/arkaik-skill/references/schema.md`.
- [ ] **Step 3:** Run `npm run validate:seeds && npm run test:fixtures && npm run lint && npx tsc --noEmit && npm run build`. Expected: all exit 0.
- [ ] **Step 4:** Commit `docs(spec): web screen formats`.

---

## Part 2: doors and agents

### Task 5: `format` through the door, the CLI and MCP

**Files:**
- Modify: `lib/services/graph/screenshots.ts`, `packages/cli/src/commands/shot.ts`, `packages/mcp/src/tools.ts`
- Modify: `docs/spec/services.md`, `docs/spec/toolchain.md`, `docs/spec/mcp.md`, `docs/arkaik-skill/skill.md`, then `npm run generate`
- Test: `tests/services/screenshots.test.js`, `tests/cli/shot.test.js`, `tests/mcp/run-mcp-tests.js`

**Interfaces:**
- Consumes: `isFormatId`, `slotKeyOf`, the ops from Task 2
- Produces: `format?: FormatId` on `ScreenshotEntry`, `ScreenshotRefusal`, `ScreenshotSkip`, `ScreenshotApplied`; refusal reason `format_not_applicable`; CLI flag `--format <id>`; MCP argument `format` on both tools

- [ ] **Step 1: Write failing tests**
  - Door: mobile and desktop for one node in one batch both apply. Two mobile entries give the `repeats V-home@web:mobile` error. `format: "tablet"` is a shape error. `ios` + `mobile` refuses the batch with `format_not_applicable`. Entries without `format` produce ops without the key.
  - CLI: a manifest `format` and the positional `--format mobile` both reach the request body; an unknown format fails before any request; output names the slot (`V-home@web:mobile`). In Kommit mode, the bundle and journal hold the format.
  - MCP: `record_screenshot` then `remove_screenshot` with `format: "desktop"` round-trip; the input schema enum equals `FORMAT_IDS`.
- [ ] **Step 2:** Run `npm run test:screenshot-door && npm run test:cli && npm run test:mcp`. Expected: FAIL.
- [ ] **Step 3:** Implement. The batch uniqueness key is `${node_id}@${slotKeyOf(slot)}`.
- [ ] **Step 4:** Document it. Skill text: a web product declares `web_formats` only when both layouts are worth a capture; a PWA is `web`, even installed on a phone.
- [ ] **Step 5:** Run Step 2's command, then `npm run generate && npm run lint && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 6:** Commit `feat(agents): record a screenshot for mobile or desktop web`.

---

## Part 3: product form, panel, cards

### Task 6: scope and card readers

**Files:**
- Modify: `lib/utils/product-scope.ts`, `lib/utils/coverage.ts`, `lib/utils/publik-preview.ts`, `lib/utils/journey-graph.ts`, `lib/utils/journey-card-size.ts`, `components/graph/nodes/ViewNode.tsx`, `lib/config/platforms.ts`
- Test: `tests/app/product-scope.test.js`, `coverage.test.js`, `publik-preview.test.js`, `journey-graph.test.js`

**Interfaces, Produces:**
- `FORMATS: readonly { id: FormatId; label: string; icon: string }[]` (`Smartphone`, `Monitor`)
- `slotLabel(slot: ShotSlot, multiPlatform: boolean): string`: `Mobile`, or `Web mobile` when `multiPlatform`; a plain slot gives the platform label
- `scopedProduct(node, scope: ProductScope, graph?: ProductGraph): ProductDefinition | null`: the stored product; else, for an acceptance with a graph, its derived product when there is exactly one; else `scope.product`
- `data.shotUrl?: string` on Journey view nodes, replacing `data.platformScreenshots`

- [ ] **Step 1: Write failing tests**
  - `scopedProduct` for an acceptance with no stored product covering a `jeu` view is `jeu` under "All products", and `null` when it covers views of two products.
  - `slotLabel` gives all four forms.
  - A view whose only shot is web desktop is not in `views-without-screenshot`.
  - Publik picks a public format shot and gives the placeholder for a private one.
  - A Journey view with only a format shot gets `shotUrl`, and its estimated height includes the 112px image.
- [ ] **Step 2:** Run the four suites. Expected: FAIL.
- [ ] **Step 3:** Implement. `scopedPlatforms` calls `scopedProduct(node, scope)` with no graph, so its answers do not change. The builder sets `shotUrl` with `coverShotOf`; card and size estimate read that one field.
- [ ] **Step 4:** Run the four suites, plus `npm run test:journey-layout`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(maps): cards show a format shot as their cover`.

### Task 7: the panel

**Files:**
- Modify: `lib/utils/screenshot-ops.ts`, `lib/hooks/useScreenshotStaleness.ts`, `components/panels/PlatformVariants.tsx`, `NodeDetailPanel.tsx`, `AcceptancePlatformsSection.tsx`, `ShotPreviewDialog.tsx`
- Modify (prop type): `components/panels/ProjectPanels.tsx`, `components/layout/PageShell.tsx`, `components/acceptances/AcceptancesPage.tsx`, `components/maps/JourneyMap.tsx`, `SystemMap.tsx`, `ScreensMap.tsx`
- Test: create `tests/app/screenshot-ops.test.js` (script `test:screenshot-ops`, added to `ci.yml`); extend `platform-variants-gates.test.js`, `read-only-gates.test.js`

**Interfaces, Produces:**
- `onScreenshot?: (ops: ScreenshotPanelOp[]) => Promise<void> | void`; each surface calls `applyMutations(ops)` once
- `fileShotOps(node: Node, format: FormatId): MutationOp[] | null`: `null` when the plain web slot is empty or the target is full
- `PlatformVariants` takes `slots: ShotSlot[]`, `shots` and `screenshotMeta` and `stale` keyed by `ShotSlotKey`, `unfiled?: string`, `onFileShot?: (format: FormatId) => void`; `onRecordScreenshot`, `onRemoveScreenshot` and `onZoomShot` take a `ShotSlot` first

- [ ] **Step 1: Write failing tests for `fileShotOps`**
  - A CI shot (`ts: "2026-11-02T10:00:00.000Z"`, commit `abc`, order 12) gives `record_screenshot` with format, value, `source: "ci"`, commit, order and that `ts`, then `remove_screenshot` on plain web. After `applyOps`, the mobile meta `ts` is unchanged and plain web is empty.
  - A legacy shot with no meta becomes `source: "manual"`, with `form` inferred from the value and no `ts`.
  - A CI shot missing commit or order is refiled as `manual`, keeping its `ts`.
  - A full target or an empty source gives `null`.
  - Applying a status edit's metadata patch to a node with format shots leaves both shots in place.
- [ ] **Step 2:** Run `npm run test:screenshot-ops`. Expected: FAIL.
- [ ] **Step 3:** Implement the helper and widen `ScreenshotPanelOp` to accept CI provenance. Run. Expected: PASS.
- [ ] **Step 4: Build the panel UI**
  - Under web: one status, one notes field, then one labelled shot area per format, two columns from a 24rem container, stacked below that. Each area has its own URL draft and file input; a shared one would send a desktop file to mobile.
  - An unfiled web shot sits above them, titled `No format yet`, with buttons `This is mobile` and `This is desktop`. A button whose target is full is disabled, with title `Mobile already has a screenshot` (or `Desktop …`).
  - Read-only: shots and captions, no buttons and no drop zone. `ReadNotes` lists every filled slot in the menu.
  - `ShotPreviewDialog` takes `slots` and `initialSlot`; tabs, arrows and earlier shots go by slot; status and notes go by platform.
- [ ] **Step 5:** Add gate assertions: no file or drop control renders without `onScreenshot`, and `PlatformVariants` renders one status select per platform, never per slot.
- [ ] **Step 6:** Run `npm run test:platform-variants-gates && npm run test:read-only-gates && npm run test:panel-semantics && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 7:** Commit `feat(panel): a mobile and a desktop screenshot under one web status`.

### Task 8: declaring formats

**Files:**
- Modify: `lib/utils/product-editing.ts`, `components/settings/ProductFormDialog.tsx`
- Test: `tests/app/product-editing.test.js`

**Interfaces, Produces:** `ProductDraft.webFormats: FormatId[]`

- [ ] **Step 1: Write failing tests.** `upsertProduct` stores `web_formats` in `FORMAT_IDS` order; drops the key when the list is empty or `web` is not selected; keeps `root_node_id`.
- [ ] **Step 2:** Run `npm run test:product-editing`. Expected: FAIL.
- [ ] **Step 3:** Implement. The form shows a `Web formats` toggle pair only while Web is checked, with the hint `One screenshot per format. Status stays shared.`
- [ ] **Step 4:** Run the suite. Expected: PASS.
- [ ] **Step 5: Check in the browser,** with a seeded project, light and dark, Expressive and Calm, at 1440px and 400px: turn formats on, file an old web shot as mobile, record a desktop shot, edit a note, reload. Both shots and the original date survive.
- [ ] **Step 6:** Commit `feat(settings): choose a product's web formats`.

---

## Part 4: Screens map

### Task 9: the wall model in slots

**Files:**
- Modify: `lib/utils/screen-wall.ts`, `lib/hooks/useDisplayPreferences.ts`
- Test: `tests/app/screen-wall.test.js`

**Interfaces, Produces:**
- `type WallLens = ShotSlotKey | "side"`
- `Wall.slots: ShotSlotKey[]`, beside the unchanged `Wall.platforms`
- `WallScreen.cells: Partial<Record<ShotSlotKey, PlatformCell>>`; `PlatformCell` gains `slot: ShotSlotKey`
- `lensSlots(wall, lens): ShotSlotKey[]`, replacing `lensPlatforms`
- `slotLens(wall: Wall, current: WallLens, platform: PlatformId): WallLens`

**Slot menu rule.** Start from `scope.platforms`. Replace `web` by the union of `productWebFormats` over the products in scope, in `FORMAT_IDS` order. Put plain `web` before them if that union is empty, or if some web view in scope resolves to no formats.

- [ ] **Step 1: Write failing tests**
  - One web-only product with both formats: `slots` is `["web:mobile", "web:desktop"]`, `platforms` is `["web"]`.
  - A live view with only a current mobile shot: cells `live-current` and `live-no-shot`; `gapCount(wall, "side")` is 1; `stripCountsLine` side by side is `Web 1/1 · 1 without a shot`, and on mobile `1/1 live on Mobile`.
  - A merge after the mobile shot but before the desktop shot makes only mobile stale.
  - "All products" with `jeu` (formats) and `docs` (web, none): slots `["web", "web:mobile", "web:desktop"]`; each view is absent in the other's slots.
  - An unfiled shot fills no format cell.
  - `resolveLens("ios")` and `resolveLens("web")` on the first wall give `web:mobile`.
  - `slotLens` for web: side → mobile → desktop → side; for a single-slot platform, today's toggle.
  - Every existing fixture has `slots` equal to `platforms`.
- [ ] **Step 2:** Run `npm run test:screen-wall`. Expected: FAIL.
- [ ] **Step 3:** Implement. `countStrip` tallies `on` and `live` once per platform, and `stale` and `noShot` per slot. `isScreensLens` accepts `side` or any key `parseSlotKey` reads.
- [ ] **Step 4:** Run the suite. Expected: PASS.
- [ ] **Step 5:** Commit with Task 10: the renderer does not compile between the two.

### Task 10: layout, frames, bar, inspector

**Files:**
- Modify: `lib/utils/screen-wall-layout.ts`, `lib/utils/screen-inspector.ts`, `components/maps/screens/aspect-cache.ts`, `ScreensBar.tsx`, `ScreenInspector.tsx`, `components/graph/nodes/wall-node-data.ts`, `WallShot.tsx`, `WallFrameNode.tsx`, `components/graph/ScreensCanvas.tsx`, `components/maps/ScreensMap.tsx`
- Modify: `tests/app/load-screen-wall.js` and `load-screen-inspector.js` if a module gains an `@/` import
- Test: `tests/app/screen-wall.test.js`, `tests/app/screen-inspector.test.js`

**Interfaces:**
- Consumes: `slotLabel` (Task 6), `Wall.slots`, `lensSlots`, `slotLens` (Task 9)
- Produces: `AspectOf = (viewId: string, slot: ShotSlotKey) => number | undefined`; `defaultAspect(slot: ShotSlotKey): number`, where mobile uses the `ios` default and desktop the `web` one; `InspectorRow.slot` and `InspectorRow.slotLabel`

- [ ] **Step 1: Write failing tests**
  - Reporting a 0.46 ratio for `V-a` / `web:mobile` leaves `aspectFrom(…, "V-a", "web:desktop", key)` undefined, even for the same shot key. A failure on one slot does not mark the other.
  - An unmeasured mobile frame is as wide as an unmeasured iOS one.
  - `inspectorRows` gives `Mobile` and `Desktop` on a web-only wall, and `Web mobile`, `Web desktop`, `iOS` on a mixed one.
- [ ] **Step 2:** Run `npm run test:screen-wall && npm run test:screen-inspector`. Expected: FAIL.
- [ ] **Step 3:** Implement. The lens shows from two slots. Hotkeys stay registered per platform and select through `slotLens`. Ghost copy uses the slot label for shots (`No shot yet`, `Live on web`) and the platform label for status. The shared "no gaps" line reads `No gaps on any screen` when formats are in view side by side.
- [ ] **Step 4:** Run both suites, then `npm run generate && npm run lint && npx tsc --noEmit && npm run build`. Expected: PASS.
- [ ] **Step 5: Check in the browser:** a web-only project with formats, the Pebbles seed (must look unchanged), and "All products" over a mix. Check the lens at a 280px-wide canvas, the W key, side by side, Gaps only, the inspector.
- [ ] **Step 6:** Commit `feat(maps): the Screens map compares mobile and desktop web`.

---

## After the stack

1. Merge, deploy, then release `arkaik` and `arkaik-mcp`. Publishing needs the owner's 2FA.
2. Move La Source in its own project, following the spec's "Moving La Source".
