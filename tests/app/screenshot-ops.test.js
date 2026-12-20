#!/usr/bin/env node

/**
 * The panel's screenshot ops (lib/utils/screenshot-ops.ts): filing a web shot
 * that has no format yet, which slots a surface lists, what each control is
 * called, and the metadata patch a status or notes edit sends.
 *
 * Filing is checked through the real `applyOps`, because what matters is the
 * graph it leaves behind: the picture moved, its date did not, nothing was lost.
 */

const { readFileSync } = require("fs");
const { join } = require("path");
const { loadSchema } = require("../schema/load-schema");
const { loadAppModule } = require("./load-app-module");

const { applyOps, coverShotOf, coverSlotOf, shotAt } = loadSchema();
const ops = loadAppModule("lib/utils/screenshot-ops.ts", "screenshot-ops");

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`PASS: ${name}`);
  else { failures++; console.log(`FAIL: ${name}${detail === undefined ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`); }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const TS = "2026-11-02T10:00:00.000Z";
const URL = "https://shots.example/home.png";
const DATA = "data:image/png;base64,AAAA";
const view = (metadata, platforms = ["web"]) => ({ id: "V-home", project_id: "P", species: "view", title: "Home", status: "live", platforms, metadata });
const ciMeta = { ts: TS, source: "ci", form: "url", commit: "abc", order: 12, ci_order: 12 };
const ciView = (over = {}) => view({ platformScreenshots: { web: URL }, platformScreenshotMeta: { web: ciMeta }, ...over });
const apply = (node, list) => applyOps({ project: { id: "P", title: "P" }, nodes: [node], edges: [] }, list, { actor: "test" });

// --- fileShotOps -------------------------------------------------------------
{
  const node = ciView();
  const filed = ops.fileShotOps(node, "mobile");
  check("a CI shot: record under the format with its own provenance, then remove the plain slot", eq(filed, [
    { op: "record_screenshot", node_id: "V-home", platform: "web", format: "mobile", form: "url", value: URL, source: "ci", commit: "abc", order: 12, ts: TS },
    { op: "remove_screenshot", node_id: "V-home", platform: "web" },
  ]), filed);
  const after = apply(node, filed).nodes[0].metadata;
  check("applied: the picture is the mobile shot", after.webFormatScreenshots.mobile === URL, after);
  check("applied: its date is unchanged", after.webFormatScreenshotMeta.mobile.ts === TS, after);
  check("applied: its commit and order are unchanged", after.webFormatScreenshotMeta.mobile.commit === "abc" && after.webFormatScreenshotMeta.mobile.order === 12);
  check("applied: the plain web slot is empty", after.platformScreenshots.web === undefined, after);
}
{
  for (const [value, form] of [[DATA, "data"], [URL, "url"], ["shots/home.png", "path"]]) {
    const node = view({ platformScreenshots: { web: value } });
    const filed = ops.fileShotOps(node, "desktop");
    const record = filed && filed[0];
    check(`a legacy shot (${form}) is refiled by hand, its form read off the value, with no ts`,
      record && record.source === "manual" && record.form === form && !("ts" in record) && !("commit" in record) && !("order" in record), filed);
    check(`…and applies (${form})`, filed && apply(node, filed).nodes[0].metadata.webFormatScreenshots.desktop === value);
  }
}
for (const missing of ["commit", "order"]) {
  const meta = { ...ciMeta };
  delete meta[missing];
  const filed = ops.fileShotOps(ciView({ platformScreenshotMeta: { web: meta } }), "mobile");
  check(`a CI shot with no ${missing} is refiled by hand and keeps its ts`,
    filed && filed[0].source === "manual" && filed[0].ts === TS && !("commit" in filed[0]) && !("order" in filed[0]), filed);
}
{
  // The target was emptied by hand but still remembers CI order 20: recording order 12 as CI would be
  // skipped as stale, and the remove right behind it would then delete the only copy.
  const node = ciView({ webFormatScreenshotMeta: { mobile: { ci_order: 20 } } });
  const after = apply(node, ops.fileShotOps(node, "mobile")).nodes[0].metadata;
  check("a target whose CI watermark is newer still receives the picture", after.webFormatScreenshots.mobile === URL, after);
  check("…with its date, and the watermark kept", after.webFormatScreenshotMeta.mobile.ts === TS && after.webFormatScreenshotMeta.mobile.ci_order === 20, after);
}
check("a full target gives null", ops.fileShotOps(ciView({ webFormatScreenshots: { mobile: "https://x.example/m.png" } }), "mobile") === null);
check("…while the other format is still open", ops.fileShotOps(ciView({ webFormatScreenshots: { mobile: "https://x.example/m.png" } }), "desktop") !== null);
check("an empty source gives null", ops.fileShotOps(view({}), "mobile") === null && ops.fileShotOps(view(undefined), "mobile") === null);

// --- a status or notes edit --------------------------------------------------
{
  const node = view({
    platformScreenshots: { ios: URL },
    webFormatScreenshots: { mobile: "m.png", desktop: "d.png" },
    webFormatScreenshotMeta: { mobile: ciMeta, desktop: { ts: TS, source: "manual", form: "path" } },
  });
  for (const [label, fields] of [["status", { platformStatuses: { web: "live" } }], ["notes", { platformNotes: { web: "Fine" } }]]) {
    const patch = ops.platformFieldsPatch(node, fields);
    const after = apply(node, [{ op: "update_node", node_id: node.id, patch }]).nodes[0].metadata;
    check(`a ${label} edit leaves both format shots and their provenance in place`,
      eq(after.webFormatScreenshots, node.metadata.webFormatScreenshots) && eq(after.webFormatScreenshotMeta, node.metadata.webFormatScreenshotMeta), after);
    check(`…leaves the platform shots, and writes the ${label}`,
      eq(after.platformScreenshots, { ios: URL }) && Object.entries(fields).every(([key, value]) => eq(after[key], value)), after);
  }
}

// --- what a panel lists ------------------------------------------------------
const formats = { id: "game", title: "Game", platforms: ["web", "ios"], web_formats: ["desktop", "mobile"] };
const plain = { id: "app", title: "App", platforms: ["web", "ios"] };
const keys = (slots) => slots.map((s) => (s.format ? `web:${s.format}` : s.platform)).join(",");
{
  const node = ciView({ webFormatScreenshots: { mobile: "m.png" }, webFormatScreenshotMeta: { mobile: { ts: TS } } });
  const withFormats = ops.panelShots(node, ["web", "ios"], formats);
  check("panel: web expands to mobile then desktop", keys(withFormats.slots) === "web:mobile,web:desktop,ios", keys(withFormats.slots));
  check("panel: the plain web shot is unfiled once formats are declared", withFormats.unfiled === URL);
  check("panel: shots and provenance are keyed by slot",
    withFormats.shots["web:mobile"] === "m.png" && withFormats.screenshotMeta["web:mobile"].ts === TS && withFormats.screenshotMeta.web.commit === "abc", withFormats);
  for (const product of [null, plain]) {
    const without = ops.panelShots(node, ["web", "ios"], product);
    check("panel: without formats web is an ordinary slot and nothing is unfiled",
      keys(without.slots) === "web,ios" && without.unfiled === undefined && without.shots.web === URL, without);
  }
  check("panel: no unfiled shot when the plain slot is empty", ops.panelShots(view({}), ["web"], formats).unfiled === undefined);
  const odd = view({ platformScreenshots: "nope", platformScreenshotMeta: 7, webFormatScreenshots: { mobile: 3 }, webFormatScreenshotMeta: null });
  check("panel: malformed stored maps read as no shots", eq(ops.panelShots(odd, ["web"], formats).shots, {}));
}

// --- what the preview pages --------------------------------------------------
{
  const full = view({ platformScreenshots: { web: "w.png", android: "a.png" }, webFormatScreenshots: { mobile: "m.png", desktop: "d.png" } }, ["ios", "web"]);
  check("preview: without formats or format shots, exactly the view's own platforms, in its own order",
    keys(ops.previewSlots(view({ platformScreenshots: { web: "w.png" } }, ["ios", "web"]), plain)) === "ios,web");
  check("preview: web expands in place, and the unfiled shot is still reachable", keys(ops.previewSlots(full, formats)) === "ios,web:mobile,web:desktop,web,android", keys(ops.previewSlots(full, formats)));
  check("preview: shots in a format the product no longer declares stay reachable", keys(ops.previewSlots(full, plain)) === "ios,web,android,web:mobile,web:desktop", keys(ops.previewSlots(full, plain)));
  check("preview: an empty undeclared format is not listed",
    keys(ops.previewSlots(view({ webFormatScreenshots: { mobile: "m.png" } }), { ...formats, web_formats: ["mobile"] })) === "web:mobile");
}

// --- the preview opens on the picture the card shows -------------------------
{
  const native = { ...formats, platforms: ["web"] };
  for (const [why, node, product, opened, listed] of [
    ["the only shot is on a platform the view does not list", view({ platformScreenshots: { ios: "i.png" } }), native, "ios", "web:mobile,web:desktop,ios"],
    ["the same, in a project without formats", view({ platformScreenshots: { ios: "i.png" } }), null, "ios", "web,ios"],
    ["a declared platform is empty beside an undeclared filled one", view({ platformScreenshots: { android: "a.png" } }, ["ios", "web"]), plain, "android", "ios,web,android"],
    ["a listed platform the product leaves out has a shot too", view({ platformScreenshots: { android: "a.png" }, webFormatScreenshots: { desktop: "d.png" } }, ["android", "web"]), native, "web:desktop", "android,web:mobile,web:desktop"],
    ["every shot is on a declared platform", view({ platformScreenshots: { web: "w.png", ios: "i.png" } }, ["ios", "web"]), plain, "ios", "ios,web"],
  ]) {
    const slots = ops.previewSlots(node, product);
    const cover = typeof coverSlotOf === "function" ? coverSlotOf(node, product) : undefined;
    check(`preview: ${why} — the slots`, keys(slots) === listed, keys(slots));
    check(`preview: ${why} — opens on the card's shot`,
      cover !== undefined && keys([cover]) === opened && shotAt(node, cover) === coverShotOf(node, product) && keys(slots).split(",").includes(keys([cover])), cover);
  }
  check("preview: a view with no shot has no slot to open on", typeof coverSlotOf === "function" && coverSlotOf(view({}), plain) === undefined);
  const journey = readFileSync(join(__dirname, "../../components/maps/JourneyMap.tsx"), "utf8");
  check("preview: the Journey card opens the dialog on its cover's slot", /setZoomSlot\(coverSlotOf\(node, scopedProduct\(node, scope\)\)\)/.test(journey));
}

// --- control names -----------------------------------------------------------
const slot = (platform, format = null) => ({ platform, format });
check("names: a plain slot beside other platforms reads as before formats existed", eq(ops.shotControlNames(slot("web"), true), {
  image: "Screenshot for Web", open: "Open the screenshot for Web larger", upload: "Upload a screenshot for Web", url: "Screenshot URL for Web", remove: "Remove screenshot",
}), ops.shotControlNames(slot("web"), true));
check("names: a plain slot on its own names no platform", eq(ops.shotControlNames(slot("web"), false), {
  image: "Screenshot", open: "Open the screenshot larger", upload: "Upload a screenshot", url: "Screenshot URL", remove: "Remove screenshot",
}), ops.shotControlNames(slot("web"), false));
check("names: every control of a format names its slot", eq(ops.shotControlNames(slot("web", "desktop"), true), {
  image: "Web desktop screenshot", open: "Open the Web desktop screenshot larger", upload: "Upload Web desktop screenshot", url: "Web desktop screenshot URL", remove: "Remove Web desktop screenshot",
}), ops.shotControlNames(slot("web", "desktop"), true));
check("names: a web-only product names the format alone", ops.shotControlNames(slot("web", "mobile"), false).upload === "Upload Mobile screenshot");

// --- an unfiled shot's names, and what a read-only panel lists ----------------
check("names: an unfiled shot is worded once, for every surface",
  eq(ops.UNFILED_SHOT && [ops.UNFILED_SHOT.label, ops.UNFILED_SHOT.noun, ops.UNFILED_SHOT.names.image, ops.UNFILED_SHOT.names.remove],
    ["No format yet", "screenshot with no format yet", "Screenshot with no format yet", "Remove the screenshot with no format yet"]));
function readOnly(product, platforms, named, multi) {
  const node = view({ platformScreenshots: { web: "w.png", ios: "i.png" }, webFormatScreenshots: { mobile: "m.png" } });
  return ops.readShots(ops.panelShots(node, platforms, product), "web", { platformNamed: named, multiPlatform: multi }).map((s) => [s.name, s.alt]);
}
if (typeof ops.readShots !== "function") check("readShots exists", false);
else {
  check("read-only: a web-only product says “Mobile screenshot”, like the editable panel",
    eq(readOnly(formats, ["web"], true, false), [["No format yet", "Screenshot with no format yet"], ["Mobile", "Mobile screenshot"]]), readOnly(formats, ["web"], true, false));
  check("read-only: beside other platforms the format names its platform", readOnly(formats, ["web", "ios"], true, true)[1][1] === "Web mobile screenshot");
  check("read-only: a plain slot keeps its wording, web-only or not",
    eq(readOnly(null, ["web"], true, false), [[undefined, "Screenshot for Web"]]) && eq(readOnly(null, ["web", "ios"], true, true), [[undefined, "Screenshot for Web"]]));
  check("read-only: a row that names no platform keeps the bare word", eq(readOnly(null, ["web"], false, false), [[undefined, "Screenshot"]]));
}

// --- a refused batch ---------------------------------------------------------
async function refusals() {
  if (typeof ops.sendShotOps !== "function") return check("sendShotOps exists", false);
  const send = async (action, write) => {
    const said = [];
    const landed = await ops.sendShotOps(action, [{ op: "remove_screenshot", node_id: "V-home", platform: "web" }], write, (m) => said.push(m));
    return { landed, said };
  };
  const ok = await send("record", async () => {});
  check("a batch that lands answers true and says nothing", ok.landed === true && ok.said.length === 0, ok);
  for (const [action, words] of [["record", "Could not save the screenshot"], ["remove", "Could not remove the screenshot"], ["file", "Could not set the screenshot's format"]]) {
    const refused = await send(action, async () => { throw new Error("web is not a platform of V-home"); });
    check(`a refused ${action} is said once, with its reason, and answers false`,
      refused.landed === false && eq(refused.said, [`${words}: web is not a platform of V-home`]), refused);
    const mute = await send(action, async () => { throw undefined; });
    check(`…and without one when there is none (${action})`, mute.landed === false && eq(mute.said, [`${words}.`]), mute);
  }
  const sync = await send("remove", () => { throw new Error("no"); });
  check("a writer that throws at once is caught too", sync.landed === false && sync.said.length === 1, sync);

  // The two cases where an enabled filing button can never work.
  for (const [why, node] of [
    ["a legacy http:// value", view({ platformScreenshots: { web: "http://old.example/a.png" } })],
    ["a view that does not list web", view({ platformScreenshots: { web: URL } }, ["ios"])],
  ]) {
    const said = [];
    const landed = await ops.sendShotOps("file", ops.fileShotOps(node, "mobile"), (list) => { apply(node, list); }, (m) => said.push(m));
    check(`filing ${why} is refused out loud`, landed === false && said.length === 1 && said[0].startsWith("Could not set the screenshot's format: "), said);
  }
}

refusals().then(() => process.exit(failures > 0 ? 1 : 0));
