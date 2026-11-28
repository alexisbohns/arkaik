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
