#!/usr/bin/env node

/**
 * A reader of a shared project sees no way to change it (project sharing, task 9).
 *
 * The server already refuses every write from a reader (403 `read_only`); this
 * suite keeps the UI honest about it. Every `.tsx` under `components/` and
 * `app/` that can reach a write — a write function from the data hooks, the
 * hooks that hand them out, or the Publish dialog — must also ask
 * `useCanEdit()`, unless it sits in `ALLOWLIST` with the reason its callers
 * already decide for it. A new surface that grows an edit control without
 * asking fails here, not in a reader's hands.
 *
 * Static, over the TypeScript AST rather than a render (no React runtime in
 * this suite). Identifiers, not substrings: `addNodeToRollup` is a pure helper
 * and must not count as `addNode`, and a comment naming `PublishDialog` is not
 * a use of it.
 */

const fs = require("fs");
const path = require("path");
const ts = require("typescript");

const ROOT = path.join(__dirname, "..", "..");

/** What a surface can write with. */
const WRITE_NAMES = new Set([
  // useNodes / useEdges / the provider
  "addNode",
  "removeNode",
  "removeNodes",
  "updateNode",
  "applyMutations",
  "addEdge",
  "removeEdge",
  "updateEdge",
  // useProject / the provider
  "saveProject",
  "updateProject",
  // useDuplicateNode
  "duplicateNode",
  // the hooks that hand out writes of their own
  "useWeighing",
  "useDuplicateNode",
  "useAcceptanceIntake",
  // Publik
  "PublishDialog",
  "setPublishOpen",
  // lib/utils/export: whole-bundle replace, archive, and import
  "saveRawBundle",
  "archiveProject",
  "importProjectFromFile",
]);

/**
 * Files that reach a write without asking, each with the one reason it may.
 * Keep it short: a leaf that only receives callbacks belongs here, a surface
 * that creates them does not.
 */
const ALLOWLIST = {
  // The projects listing: imports land in the user's own projects, never in a
  // shared one; its cards gate on `ProjectSummary.access` (no provider there).
  "app/projects/page.tsx": "imports create the user's own projects; cards gate on ProjectSummary.access",
  // The dialog itself: the layout mounts it only for an editor.
  "components/publik/PublishDialog.tsx": "the dialog itself; app/project/[id]/layout.tsx mounts it only when canEdit",
  // Its writes only ever reach PageShell's panel props, and ProjectPanels drops
  // those for a reader; the wall itself has nothing to change.
  "components/maps/ScreensMap.tsx": "writes reach only the panel props, which ProjectPanels drops for a reader",
  // Only reachable from the settings page, which passes `readOnly` for a non-owner.
  "components/settings/ProductManagerPanel.tsx": "settings page passes readOnly for a non-owner",
  // An import never writes the project being read: it creates a NEW project in
  // the user's own account or browser, which a reader may do from anything they can read.
  "components/layout/ProjectSwitcher.tsx": "importProjectFromFile copies the open project into a NEW project of the user's own",
  "components/publik/ImportSnapshotButton.tsx": "importProjectFromFile creates a NEW project of the user's own from a public snapshot",
  "components/sync/RestoreDialog.tsx": "importProjectFromFile restores a backup as a NEW local project, never in place",
};

let failures = 0;
function assert(cond, message, detail) {
  if (cond) console.log(`PASS: ${message}`);
  else {
    failures++;
    console.log(`FAIL: ${message}${detail ? ` — ${detail}` : ""}`);
  }
}

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

function parse(file) {
  return ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/** Every identifier in a file (JSX tag names and property names included). */
function identifiers(node, out = new Set()) {
  if (ts.isIdentifier(node)) out.add(node.text);
  // A block body: `forEachChild` stops at the first truthy return.
  ts.forEachChild(node, (child) => {
    identifiers(child, out);
  });
  return out;
}

const rel = (file) => path.relative(ROOT, file).split(path.sep).join("/");

// ─── 1. every surface that reaches a write asks useCanEdit ────────────────────

const files = [...walkFiles(path.join(ROOT, "components")), ...walkFiles(path.join(ROOT, "app"))];
const ungated = [];
const reaching = new Set();
for (const file of files) {
  const ids = identifiers(parse(file));
  const writes = [...ids].filter((id) => WRITE_NAMES.has(id));
  if (writes.length === 0) continue;
  reaching.add(rel(file));
  if (ids.has("useCanEdit")) continue;
  if (ALLOWLIST[rel(file)]) continue;
  ungated.push(`${rel(file)} (${writes.join(", ")})`);
}
assert(
  ungated.length === 0,
  "every surface that reaches a write reads useCanEdit() or is allowlisted",
  `ungated:\n  ${ungated.join("\n  ")}`,
);

// A stale entry hides nothing today but would excuse a future regression.
const stale = Object.keys(ALLOWLIST).filter((file) => !reaching.has(file));
assert(stale.length === 0, "every allowlist entry still reaches a write", stale.join(", "));
for (const [file, reason] of Object.entries(ALLOWLIST)) {
  assert(typeof reason === "string" && reason.trim().length > 0, `allowlist entry ${file} gives a reason`);
}

// ScreensMap's allowlist entry rests on ONE chokepoint: ProjectPanels drops the
// edit props a page hands it. Reading `useCanEdit` is not enough — the value
// must actually condition them, or the entry excuses a surface that can write.
{
  const panelsFile = path.join(ROOT, "components", "panels", "ProjectPanels.tsx");
  const panels = parse(panelsFile);
  const source = fs.readFileSync(panelsFile, "utf8");
  /** `const <name> = <expr>` declarations, by name. */
  const consts = new Map();
  (function collect(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      consts.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, collect);
  })(panels);

  const canEditInit = consts.get("canEdit");
  assert(
    canEditInit !== undefined && canEditInit.getText(panels) === "useCanEdit()",
    "ProjectPanels derives `canEdit` from useCanEdit()",
    canEditInit && canEditInit.getText(panels),
  );
  for (const name of ["onUpdate", "onScreenshot", "intake", "onDelete", "onCreateNode", "relations"]) {
    const init = consts.get(name);
    const ok =
      init !== undefined &&
      ts.isConditionalExpression(init) &&
      init.condition.getText(panels).trim() === "canEdit" &&
      init.whenFalse.getText(panels).trim() === "undefined";
    assert(ok, `ProjectPanels drops ${name} for a reader (canEdit ? … : undefined)`, init && init.getText(panels));
  }
  assert(!/\bonUpdate=\{pageOnUpdate\}|\bintake=\{pageIntake\}/.test(source), "ProjectPanels never forwards the page's raw onUpdate/intake");
}

// Without `onScreenshot` no panel section may hold a screenshot write: the handlers
// come from one hook, which answers none of them. `PlatformVariants` then draws no
// control (platform-variants-gates.test.js).
{
  const hook = fs.readFileSync(path.join(ROOT, "lib", "hooks", "useShotWrites.ts"), "utf8");
  assert(/if \(!onScreenshot\) return \{ busy \};/.test(hook), "useShotWrites hands out no writer without onScreenshot");
  for (const name of ["NodeDetailPanel.tsx", "AcceptancePlatformsSection.tsx"]) {
    const file = path.join(ROOT, "components", "panels", name);
    const parsed = parse(file);
    const variants = elements(parsed, parsed).filter((el) => el.tag === "PlatformVariants");
    assert(variants.length === 1, `${name} mounts PlatformVariants once`);
    for (const prop of ["onRecordScreenshot", "onRemoveScreenshot", "onFileShot"]) {
      const value = variants[0] && attrText(parsed, variants[0].opening, prop);
      assert(value === `{shotWrites.${prop}}`, `${name}: ${prop} comes from useShotWrites`, value);
    }
    assert(/const shotWrites = useShotWrites\(node, onScreenshot\);/.test(fs.readFileSync(file, "utf8")), `${name}: shotWrites follows onScreenshot`);
  }
}

// Filing is two ops that must land or fail together, so every surface hands the
// whole list to ONE applyMutations call.
{
  const writers = [];
  for (const file of files) {
    const parsed = parse(file);
    for (const el of elements(parsed, parsed)) {
      const value = el.tag === "PageShell" ? attrText(parsed, el.opening, "onScreenshot") : undefined;
      if (value === undefined) continue;
      writers.push(rel(file));
      assert(
        /^\{async \(ops\) => \{\s*await applyMutations\(ops\);\s*\}\}$/.test(value),
        `${rel(file)} sends a screenshot batch as one applyMutations(ops)`,
        value,
      );
    }
  }
  assert(writers.length === 7, "all seven surfaces that write screenshots are covered", writers.join(", "));
  const hook = fs.readFileSync(path.join(ROOT, "lib", "hooks", "useShotWrites.ts"), "utf8");
  assert(/sendShotOps\(/.test(hook) && /toast\.error/.test(hook), "useShotWrites says a refused batch in a toast");
}

// Copy and guards a reader must not meet: advice to create something, and a
// save path that would only end in a 403.
{
  const deliveryFile = path.join(ROOT, "app", "project", "[id]", "delivery", "page.tsx");
  const delivery = fs.readFileSync(deliveryFile, "utf8");
  const withoutEditorCopy = delivery.replace(/canEdit\s*\?\s*"[^"]*or create a node\.?"\s*:\s*"[^"]*"/g, "");
  assert(
    !/create a node/.test(withoutEditorCopy.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, "")),
    "the delivery empty state only says 'create a node' to an editor",
  );

  const screens = fs.readFileSync(path.join(ROOT, "components", "maps", "ScreensMap.tsx"), "utf8");
  assert(
    /\{canEdit \? <>, and you can add one from a view&apos;s panel\.<\/> : "\."\}/.test(screens) && !/anyone can add one/.test(screens),
    "the screens wall only tells an editor they can add a screenshot",
  );

  const positioning = parse(path.join(ROOT, "components", "settings", "PositioningPanel.tsx"));
  let saveFn = null;
  (function find(node) {
    if (ts.isFunctionDeclaration(node) && node.name && node.name.text === "save") saveFn = node;
    ts.forEachChild(node, find);
  })(positioning);
  const firstStatement = saveFn && saveFn.body.statements[0];
  assert(
    firstStatement !== undefined && /^if \(!canEdit\b/.test(firstStatement.getText(positioning)),
    "PositioningPanel.save() refuses first thing for a reader",
    firstStatement && firstStatement.getText(positioning),
  );
}

// ─── 2. Publish does not exist for a reader ───────────────────────────────────

const sidebarFile = path.join(ROOT, "components", "layout", "ProjectSidebar.tsx");
const sidebar = parse(sidebarFile);
assert(identifiers(sidebar).has("useCanEdit"), "ProjectSidebar reads useCanEdit()");

/** Every JSX opening element, as `{ tag, opening, node }`. */
function elements(source, node, out = []) {
  if (ts.isJsxElement(node)) out.push({ tag: node.openingElement.tagName.getText(source), opening: node.openingElement, node });
  else if (ts.isJsxSelfClosingElement(node)) out.push({ tag: node.tagName.getText(source), opening: node, node });
  ts.forEachChild(node, (child) => {
    elements(source, child, out);
  });
  return out;
}

function attrText(source, opening, name) {
  const found = opening.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(source) === name);
  return found && found.initializer ? found.initializer.getText(source) : undefined;
}

const switcherEl = elements(sidebar, sidebar).find((el) => el.tag === "ProjectSwitcher");
const publishProp = switcherEl && attrText(sidebar, switcherEl.opening, "onOpenPublish");
assert(
  publishProp !== undefined && /\bcanEdit\b/.test(publishProp),
  "ProjectSidebar hands the switcher onOpenPublish only when canEdit",
  `onOpenPublish={${publishProp}}`,
);

/** Whether `node` renders only when `name` is truthy (`name && …` or `name ? … : …`). */
function guardedBy(source, node, name) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      if (new RegExp(`\\b${name}\\b`).test(current.left.getText(source)) && current.right.pos <= node.pos) return true;
    }
    if (ts.isConditionalExpression(current)) {
      const cond = current.condition.getText(source);
      if (cond.trim() === name && current.whenTrue.pos <= node.pos && node.end <= current.whenTrue.end) return true;
    }
  }
  return false;
}

const switcherFile = path.join(ROOT, "components", "layout", "ProjectSwitcher.tsx");
const switcher = parse(switcherFile);
const publishItem = elements(switcher, switcher).find(
  (el) => el.tag === "DropdownMenuItem" && /\bonOpenPublish\b/.test(attrText(switcher, el.opening, "onClick") ?? ""),
);
assert(publishItem !== undefined, "ProjectSwitcher has a Publish item wired to onOpenPublish");
assert(
  publishItem !== undefined && guardedBy(switcher, publishItem.node, "onOpenPublish"),
  "the switcher's Publish item renders only when onOpenPublish is given",
);

const layoutFile = path.join(ROOT, "app", "project", "[id]", "layout.tsx");
const layout = parse(layoutFile);
const layoutEls = elements(layout, layout);
const dialog = layoutEls.find((el) => el.tag === "PublishDialog");
assert(dialog !== undefined && guardedBy(layout, dialog.node, "canEdit"), "the layout mounts PublishDialog only when canEdit");
const palette = layoutEls.find((el) => el.tag === "CommandPalette");
const paletteCommands = palette && attrText(layout, palette.opening, "commands");
assert(
  paletteCommands !== undefined && /\bcanEdit\b/.test(paletteCommands),
  "the ⌘K palette's commands are filtered by canEdit (no create, no publish for a reader)",
  `commands={${paletteCommands}}`,
);

console.log(failures === 0 ? "\nAll read-only gate checks passed." : `\n${failures} read-only gate check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
