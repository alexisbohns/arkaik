#!/usr/bin/env node

/**
 * `PlatformVariants` renders a screenshot write control only when the handler
 * that would carry it is passed (#531).
 *
 * Read-only surfaces (overview, pyramid, history…) mount the panel without
 * `onRecordScreenshot` / `onRemoveScreenshot`. Before the fix they still drew
 * the drop zone, the URL field and the Remove button, and every one of them
 * silently did nothing. The gate is the same shape `AcceptancePlatformsSection`
 * has on `onUpdate`: no handler, no control.
 *
 * Static, over the TypeScript AST rather than a render — there is no React
 * runtime in this suite (see `panel-semantics.test.js` for the reasoning). Each
 * control is found by a mark that survives restyling, then its ancestors are
 * walked to prove it only renders on the side of a condition where the handler
 * is present.
 */

const fs = require("fs");
const path = require("path");
const ts = require("typescript");

const FILE = path.join(__dirname, "..", "..", "components", "panels", "PlatformVariants.tsx");
const source = ts.createSourceFile(FILE, fs.readFileSync(FILE, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

let failures = 0;
function assert(cond, message, detail) {
  if (cond) console.log(`PASS: ${message}`);
  else {
    failures++;
    console.log(`FAIL: ${message}${detail ? ` — ${detail}` : ""}`);
  }
}

/** Every JSX element, as `{ tag, opening, node }`. */
function elements(node, out = []) {
  if (ts.isJsxElement(node)) {
    out.push({ tag: node.openingElement.tagName.getText(source), opening: node.openingElement, node });
  } else if (ts.isJsxSelfClosingElement(node)) {
    out.push({ tag: node.tagName.getText(source), opening: node, node });
  }
  // A block body, not `(child) => elements(child, out)`: `forEachChild` stops at
  // the first truthy return, and `out` is always truthy.
  ts.forEachChild(node, (child) => {
    elements(child, out);
  });
  return out;
}

function attr(opening, name) {
  const found = opening.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(source) === name);
  if (!found || !found.initializer) return undefined;
  return ts.isStringLiteral(found.initializer) ? found.initializer.text : found.initializer.getText(source);
}

/**
 * Whether `node` only renders when `handler` is truthy: some ancestor is
 * `handler && <…node…>`, `handler ? <…node…> : …`, or `!handler ? … : <…node…>`.
 */
function gatedOn(node, handler) {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      parent.right === child &&
      parent.left.getText(source) === handler
    ) {
      return true;
    }
    if (ts.isConditionalExpression(parent)) {
      const cond = parent.condition.getText(source);
      if (cond === handler && parent.whenTrue === child) return true;
      if (cond === `!${handler}` && parent.whenFalse === child) return true;
    }
  }
  return false;
}

const all = elements(source);
const controls = [
  {
    label: "the Remove button",
    handler: "onRemoveScreenshot",
    // `names.remove`: "Remove screenshot", plus the slot for a web format (screenshot-ops.test.js pins the words).
    find: (e) => e.tag === "Button" && attr(e.opening, "aria-label") === "{names.remove}",
  },
  {
    label: "the drop zone",
    handler: "onRecordScreenshot",
    find: (e) => e.tag === "div" && attr(e.opening, "role") === "button" && attr(e.opening, "onDrop") !== undefined,
  },
  {
    label: "the URL field's form",
    handler: "onRecordScreenshot",
    find: (e) => e.tag === "form",
  },
  {
    label: "the hidden file input",
    handler: "onRecordScreenshot",
    find: (e) => e.tag === "input" && attr(e.opening, "type") === "file",
  },
  {
    label: "the “This is mobile / desktop” button",
    handler: "onFileShot",
    find: (e) => e.tag === "Button" && e.node.getText(source).includes("This is "),
  },
];

for (const { label, handler, find } of controls) {
  const matches = all.filter(find);
  assert(matches.length === 1, `exactly one ${label} in PlatformVariants`, `found ${matches.length}`);
  if (matches.length === 1) {
    assert(gatedOn(matches[0].node, handler), `${label} renders only when ${handler} is passed`);
  }
}

// The read-only branch says there is nothing, rather than leaving the field blank.
assert(
  /:\s*!onRecordScreenshot\s*\?/.test(source.text) && source.text.includes("No screenshot"),
  "with no shot and no record handler, the field reads “No screenshot”",
);

// The status and notes controls are NOT gated here: the view section always
// passes their handlers. Pinning that keeps this test from passing because a
// refactor hid the whole field set.
assert(
  all.some((e) => e.tag === "Textarea") && all.some((e) => e.tag === "Select"),
  "the notes and status controls still render",
);

// ─── one status and one note per platform, one shot area per slot ─────────────

/** Every call to `name`. */
function callsTo(name, node = source, out = []) {
  if (ts.isCallExpression(node) && node.expression.getText(source) === name) out.push(node);
  ts.forEachChild(node, (child) => {
    callsTo(name, child, out);
  });
  return out;
}

/** The name of the function declaration `node` sits in, nearest first. */
function enclosingFunctions(node) {
  const names = [];
  for (let p = node.parent; p; p = p.parent) if (ts.isFunctionDeclaration(p) && p.name) names.push(p.name.text);
  return names;
}

/** What the nearest enclosing `.map(…)` callbacks iterate, as source text. */
function mappedOver(node) {
  const out = [];
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && p.expression.name.text === "map") {
      out.push(p.expression.expression.getText(source));
    }
  }
  return out;
}

for (const [what, tag, fn] of [["status select", "Select", "statusSelect"], ["notes field", "Textarea", "notesField"]]) {
  const drawn = all.filter((e) => e.tag === tag);
  assert(drawn.length === 1 && enclosingFunctions(drawn[0].node)[0] === fn, `the ${what} is written once, in ${fn}`, `found ${drawn.length}`);
  const calls = callsTo(fn);
  const overPlatforms = calls.filter((call) => mappedOver(call).join() === "shown");
  const single = calls.filter((call) => mappedOver(call).length === 0);
  assert(
    calls.length === 2 && overPlatforms.length === 1 && single.length === 1,
    `one ${what} per platform of the menu, or one alone, never one per slot`,
    calls.map((call) => mappedOver(call).join(" in ") || "(no map)").join("; "),
  );
}

// Two drop zones sit side by side for a web product with formats. Each area owns its
// draft, its drag state and its file input: a shared one would send a desktop file to mobile.
for (const { label, find } of controls.slice(0, 4)) {
  const owner = all.filter(find).map((e) => enclosingFunctions(e.node).at(-1));
  assert(owner.length === 1 && owner[0] === "ShotArea", `${label} belongs to ShotArea, one per slot`, owner.join());
}
{
  const states = callsTo("useState").concat(callsTo("useRef"));
  const owned = states.filter((call) => enclosingFunctions(call).at(-1) === "ShotArea").map((call) => call.parent.name.getText(source));
  assert(
    ["[urlDraft, setUrlDraft]", "[dragOver, setDragOver]", "fileInputRef"].every((name) => owned.includes(name)),
    "the URL draft, the drag state and the file input are ShotArea's own",
    owned.join(", "),
  );
}

// ─── the two sections that mount it ───────────────────────────────────────────

for (const name of ["NodeDetailPanel.tsx", "AcceptancePlatformsSection.tsx"]) {
  const text = fs.readFileSync(path.join(path.dirname(FILE), name), "utf8");
  assert(text.includes("platformFieldsPatch("), `${name}: a status or notes edit goes through platformFieldsPatch, which keeps every stored shot`);
  assert(!/(platformScreenshots|webFormatScreenshots)\w*\s*:/.test(text), `${name}: no metadata patch writes a screenshot`);
}

{
  const text = fs.readFileSync(path.join(path.dirname(FILE), "AcceptancePlatformsSection.tsx"), "utf8");
  assert(
    /buildProductGraph\(allNodes, allEdges\)/.test(text) && /scopedProduct\(node, scope, graph\)/.test(text),
    "an acceptance's product is read with the graph, so one that stores none answers to what it covers",
  );
  assert(/multiPlatform: scope\.isMultiPlatform/.test(text), "read-only notes name a format's platform only when the scope has several");
}

// A refused write must not look like one that worked: the draft clears, and focus
// moves to the filled slot, only on the answer.
assert(/if \(await onRecordScreenshot\(slot, "url", value\)\) setUrlDraft\(""\);/.test(source.text), "the URL draft clears only once the shot is recorded");
assert(/const filed = await onFileShot\(format\);/.test(source.text), "after filing, focus follows the result");
{
  const file = all.find(controls[4].find);
  assert(attr(file.opening, "aria-describedby") !== undefined && attr(file.opening, "title") !== undefined, "a filing button that is off says why in its title and in a described text");
}

// The wording of an unfiled shot lives beside `shotControlNames`.
for (const name of ["PlatformVariants.tsx", "AcceptancePlatformsSection.tsx", "ShotPreviewDialog.tsx"]) {
  assert(!/no format yet/i.test(fs.readFileSync(path.join(path.dirname(FILE), name), "utf8")), `${name} takes the unfiled wording from UNFILED_SHOT`);
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
