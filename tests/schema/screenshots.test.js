#!/usr/bin/env node

/**
 * Screenshots as events (docs/superpowers/specs/2026-11-01-screenshot-events-design.md):
 * the two event types, the decision function every writer shares, the two
 * applyOps cases, the history reducers and the cross-check warning.
 *
 * Pure functions over plain objects — no store, no filesystem. Assertions
 * are by identity, never by count.
 */

const { loadSchema } = require("./load-schema");

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`PASS: ${name}`);
  else { failures++; console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`); }
}

const schema = loadSchema();
const { makeEvent, JOURNAL_EVENT_TYPES } = schema;

// --- upload sniffing (hosted storage, spec 2026-12-19) ----------------
// Shared by the server's upload route and the MCP/CLI, which check a local
// file BEFORE its bytes leave the machine.
{
  const { sniffScreenshotImage, MAX_SCREENSHOT_UPLOAD_BYTES } = schema;
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  check("upload cap is 4 MB", MAX_SCREENSHOT_UPLOAD_BYTES === 4 * 1024 * 1024);
  check("sniff reads a png", sniffScreenshotImage(png)?.ext === "png" && sniffScreenshotImage(png)?.contentType === "image/png");
  check("sniff refuses text (a private key, a .env)", sniffScreenshotImage(Uint8Array.from(Buffer.from("-----BEGIN OPENSSH PRIVATE KEY-----"))) === null);
  check("sniff refuses svg", sniffScreenshotImage(Uint8Array.from(Buffer.from("<svg/>"))) === null);
}

// --- event vocabulary -------------------------------------------------

check("screenshot.recorded is in the known vocabulary", JOURNAL_EVENT_TYPES.includes("screenshot.recorded"));
check("screenshot.removed is in the known vocabulary", JOURNAL_EVENT_TYPES.includes("screenshot.removed"));

{
  const ev = makeEvent("screenshot.recorded", {
    node_id: "V-home", platform: "ios", source: "ci", form: "url",
    url: "https://shots.example/abc.png", commit: "deadbeef", order: 412, detail: "HomeTest.default",
  }, { actor: "arkaik-ci", ts: "2026-11-01T10:00:00.000Z" });
  check("a full ci screenshot.recorded validates", ev.type === "screenshot.recorded" && ev.order === 412 && ev.actor === "arkaik-ci", JSON.stringify(ev));
}
{
  const ev = makeEvent("screenshot.recorded", { node_id: "V-home", platform: "web", source: "manual", form: "data" });
  check("a manual data-form event validates with no url", ev.form === "data" && ev.url === undefined, JSON.stringify(ev));
}
{
  let threw = false;
  try { makeEvent("screenshot.recorded", { node_id: "V-home", platform: "web", source: "robot", form: "url", url: "https://x/y.png" }); } catch { threw = true; }
  check("an unknown source is refused by the event schema", threw);
}
{
  let threw = false;
  try { makeEvent("screenshot.recorded", { node_id: "V-home", platform: "web", source: "ci", form: "url", url: "https://x/y.png", order: 1.5 }); } catch { threw = true; }
  check("a non-integer order is refused by the event schema", threw);
}
{
  // `format` is described on the schema but never made strict: the journal is append-only, so an event naming a format this build does not know has to keep parsing.
  const known = makeEvent("screenshot.recorded", { node_id: "V-home", platform: "web", format: "mobile", source: "manual", form: "data" });
  check("a screenshot.recorded with a known format keeps it", known.format === "mobile", JSON.stringify(known));
  const unknown = makeEvent("screenshot.recorded", { node_id: "V-home", platform: "web", format: "tablet", source: "manual", form: "data" });
  check("a screenshot.recorded with an unknown format still parses and keeps it", unknown.format === "tablet", JSON.stringify(unknown));
  const onIos = makeEvent("screenshot.recorded", { node_id: "V-home", platform: "ios", format: "mobile", source: "manual", form: "data" });
  check("a screenshot.recorded with a format on another platform still parses and keeps it", onIos.platform === "ios" && onIos.format === "mobile", JSON.stringify(onIos));
  const removed = makeEvent("screenshot.removed", { node_id: "V-home", platform: "web", format: "tablet" });
  check("a screenshot.removed with an unknown format still parses and keeps it", removed.format === "tablet", JSON.stringify(removed));
  const plain = makeEvent("screenshot.removed", { node_id: "V-home", platform: "web" });
  check("a screenshot.removed without a format gains no format key", !("format" in plain), JSON.stringify(plain));
  const plainRec = makeEvent("screenshot.recorded", { node_id: "V-home", platform: "web", source: "manual", form: "data" });
  check("a screenshot.recorded without a format gains no format key", !("format" in plainRec), JSON.stringify(plainRec));
}
{
  const ev = makeEvent("screenshot.removed", { node_id: "V-home", platform: "android" });
  check("screenshot.removed validates", ev.type === "screenshot.removed" && ev.platform === "android");
}

// --- slot meta -------------------------------------

{
  const { NodeMetadataSchema } = schema;
  const parsed = NodeMetadataSchema.safeParse({
    platformScreenshots: { ios: "https://shots.example/a.png" },
    platformScreenshotMeta: { ios: { ts: "2026-11-01T10:00:00.000Z", source: "ci", form: "url", commit: "deadbeef", order: 3, ci_order: 3 } },
  });
  check("platformScreenshotMeta parses", parsed.success, JSON.stringify(parsed.error?.issues));
  const bare = NodeMetadataSchema.safeParse({ platformScreenshotMeta: { web: { ci_order: 9 } } });
  check("a watermark-only meta entry parses (slot removed, watermark kept)", bare.success, JSON.stringify(bare.error?.issues));
  const bad = NodeMetadataSchema.safeParse({ platformScreenshotMeta: { web: { ts: "x", source: "bot", form: "url" } } });
  check("an unknown meta source is refused", !bad.success);
}

// --- decision --------------------------------------------------

const { decideScreenshot, isValidScreenshotValue } = schema;

function view(id, extra = {}) {
  return { id, project_id: "p", species: "view", title: id, status: "live", platforms: ["web", "ios"], ...extra };
}
const ci = (over = {}) => ({ node_id: "V-home", platform: "ios", source: "ci", form: "url", value: "https://s/a.png", commit: "c1", order: 10, ...over });
const manual = (over = {}) => ({ node_id: "V-home", platform: "ios", source: "manual", form: "url", value: "https://s/m.png", ...over });

check("https is a valid url form", isValidScreenshotValue("url", "https://s/a.png"));
check("http is not a valid url form", !isValidScreenshotValue("url", "http://s/a.png"));
check("a relative path is a valid path form", isValidScreenshotValue("path", "assets/web/home.png"));
check("a leading slash is not a valid path form", !isValidScreenshotValue("path", "/assets/home.png"));
check("a scheme is not a valid path form", !isValidScreenshotValue("path", "https://s/a.png"));
check("an image data uri is a valid data form", isValidScreenshotValue("data", "data:image/png;base64,AAAA"));
check("a case-insensitive image data uri is valid", isValidScreenshotValue("data", "data:IMAGE/PNG;base64,AAAA"));
check("a bare data:image/ prefix is not valid", !isValidScreenshotValue("data", "data:image/"));
check("a path climbing out is not valid", !isValidScreenshotValue("path", "../../etc/x.png"));
check("a non-image data uri is not a valid data form", !isValidScreenshotValue("data", "data:text/plain;base64,AAAA"));

{
  const d = decideScreenshot(undefined, ci());
  check("an unknown node refuses node_not_found", d.kind === "refuse" && d.code === "node_not_found", JSON.stringify(d));
}
{
  const d = decideScreenshot(view("DM-x", { species: "data-model" }), ci({ node_id: "DM-x" }));
  check("a data model refuses not_shot_bearing", d.kind === "refuse" && d.code === "not_shot_bearing", JSON.stringify(d));
}
{
  const d = decideScreenshot(view("V-home"), ci({ platform: "android" }));
  check("a platform the node does not list refuses platform_not_applicable", d.kind === "refuse" && d.code === "platform_not_applicable", JSON.stringify(d));
}
{
  const d = decideScreenshot(view("V-home"), ci({ value: "http://s/a.png" }));
  check("an http url refuses invalid_screenshot", d.kind === "refuse" && d.code === "invalid_screenshot", JSON.stringify(d));
}
{
  const d = decideScreenshot(view("V-home"), ci({ order: undefined }));
  check("a ci shot without order refuses invalid_screenshot", d.kind === "refuse" && d.code === "invalid_screenshot", JSON.stringify(d));
}
{
  const d = decideScreenshot(view("V-home"), manual({ form: "data", value: "data:image/png;base64,AAAA" }));
  check("a manual data shot on a fresh slot applies", d.kind === "apply", JSON.stringify(d));
}
{
  const node = view("V-home", { metadata: { platformScreenshots: { ios: "https://s/a.png" }, platformScreenshotMeta: { ios: { source: "ci", form: "url", order: 10, ci_order: 10 } } } });
  const d = decideScreenshot(node, ci({ order: 9, value: "https://s/old.png" }));
  check("a ci shot below the watermark skips stale_order", d.kind === "skip" && d.reason === "stale_order", JSON.stringify(d));
  const same = decideScreenshot(node, ci({ order: 11 }));
  check("the same value again skips unchanged", same.kind === "skip" && same.reason === "unchanged", JSON.stringify(same));
  const equal = decideScreenshot(node, ci({ order: 10, value: "https://s/b.png" }));
  check("a ci shot at the watermark applies (equal order is a re-run of the same height)", equal.kind === "apply", JSON.stringify(equal));
  const person = decideScreenshot(node, manual());
  check("a manual shot always applies over a ci one", person.kind === "apply", JSON.stringify(person));
}
{
  const afterManual = view("V-home", { metadata: { platformScreenshots: { ios: "https://s/m.png" }, platformScreenshotMeta: { ios: { source: "manual", form: "url", ci_order: 10 } } } });
  const late = decideScreenshot(afterManual, ci({ order: 9 }));
  check("a late ci re-run below the watermark cannot overwrite a manual shot", late.kind === "skip" && late.reason === "stale_order", JSON.stringify(late));
  const fresh = decideScreenshot(afterManual, ci({ order: 12 }));
  check("a newer ci shot replaces a manual one", fresh.kind === "apply", JSON.stringify(fresh));
}
{
  const removed = view("V-home", { metadata: { platformScreenshotMeta: { ios: { ci_order: 10 } } } });
  const d = decideScreenshot(removed, ci({ order: 9 }));
  check("the watermark survives a removal", d.kind === "skip" && d.reason === "stale_order", JSON.stringify(d));
}

// --- ops --------------------

const { applyOps, MutationError } = schema;
const graph = (nodes) => ({ projectId: "p", nodes, edges: [] });
const TS = "2026-11-01T10:00:00.000Z";

{
  const out = applyOps(graph([view("V-home")]), [{ op: "record_screenshot", ...ci(), ts: TS }]);
  const node = out.nodes.find((n) => n.id === "V-home");
  check("record_screenshot writes the slot", node.metadata.platformScreenshots.ios === "https://s/a.png", JSON.stringify(node.metadata));
  const meta = node.metadata.platformScreenshotMeta.ios;
  check("record_screenshot writes the meta and the watermark", meta.ts === TS && meta.source === "ci" && meta.form === "url" && meta.commit === "c1" && meta.order === 10 && meta.ci_order === 10, JSON.stringify(meta));
  const ev = out.eventInputs.find((e) => e.type === "screenshot.recorded");
  check("record_screenshot emits screenshot.recorded with the url", ev && ev.payload.node_id === "V-home" && ev.payload.platform === "ios" && ev.payload.url === "https://s/a.png" && ev.payload.order === 10 && ev.payload.source === "ci", JSON.stringify(ev));
  check("no node.updated is emitted for the slot path", !out.eventInputs.some((e) => e.type === "node.updated"));
}
{
  const out = applyOps(graph([view("V-home")]), [{ op: "record_screenshot", ...manual({ form: "data", value: "data:image/png;base64,AAAA" }), ts: TS }]);
  const ev = out.eventInputs.find((e) => e.type === "screenshot.recorded");
  check("a data-form shot emits no url", ev && ev.payload.form === "data" && !("url" in ev.payload), JSON.stringify(ev));
  const withCommit = applyOps(graph([view("V-home")]), [{ op: "record_screenshot", ...manual({ commit: "c1" }), ts: TS }]);
  const cev = withCommit.eventInputs.find((e) => e.type === "screenshot.recorded");
  check("a manual shot with a commit records it nowhere", withCommit.nodes[0].metadata.platformScreenshotMeta.ios.commit === undefined && cev && !("commit" in cev.payload), JSON.stringify(cev));
  check("a data-form shot still fills the slot", out.nodes[0].metadata.platformScreenshots.ios.startsWith("data:image/png"));
}
{
  const seeded = view("V-home", { metadata: { platformScreenshots: { ios: "https://s/a.png" }, platformScreenshotMeta: { ios: { source: "ci", form: "url", order: 10, ci_order: 10 } } } });
  const out = applyOps(graph([seeded]), [{ op: "record_screenshot", ...ci({ order: 9, value: "https://s/old.png" }) }]);
  check("a stale_order shot is a no-op: no event", out.eventInputs.length === 0, JSON.stringify(out.eventInputs));
  check("a stale_order shot is a no-op: slot untouched", out.nodes[0].metadata.platformScreenshots.ios === "https://s/a.png");
  const same = applyOps(graph([seeded]), [{ op: "record_screenshot", ...ci({ order: 11 }) }]);
  check("an unchanged shot is a no-op", same.eventInputs.length === 0);
  const person = applyOps(graph([seeded]), [{ op: "record_screenshot", ...manual(), ts: TS }]);
  const meta = person.nodes[0].metadata.platformScreenshotMeta.ios;
  check("a manual shot over a ci one keeps the watermark", meta.source === "manual" && meta.ci_order === 10 && meta.order === undefined, JSON.stringify(meta));
  const newer = applyOps(graph([person.nodes[0]]), [{ op: "record_screenshot", ...ci({ order: 12, value: "https://s/c.png" }), ts: TS }]);
  check("a newer ci shot raises the watermark", newer.nodes[0].metadata.platformScreenshotMeta.ios.ci_order === 12);
}
{
  const seeded = view("V-home", { metadata: { platformScreenshots: { ios: "https://s/a.png", web: "https://s/w.png" }, platformScreenshotMeta: { ios: { source: "ci", form: "url", order: 10, ci_order: 10 } }, platformNotes: { ios: "keep me" } } });
  const out = applyOps(graph([seeded]), [{ op: "remove_screenshot", node_id: "V-home", platform: "ios" }]);
  const md = out.nodes[0].metadata;
  check("remove_screenshot clears the slot", md.platformScreenshots.ios === undefined && md.platformScreenshots.web === "https://s/w.png", JSON.stringify(md));
  check("remove_screenshot keeps only the watermark in the meta", JSON.stringify(md.platformScreenshotMeta.ios) === JSON.stringify({ ci_order: 10 }), JSON.stringify(md.platformScreenshotMeta));
  check("remove_screenshot leaves sibling metadata alone", md.platformNotes.ios === "keep me");
  check("remove_screenshot emits screenshot.removed", out.eventInputs.some((e) => e.type === "screenshot.removed" && e.payload.platform === "ios"));
  const again = applyOps(graph([out.nodes[0]]), [{ op: "remove_screenshot", node_id: "V-home", platform: "ios" }]);
  check("removing an empty slot is a no-op", again.eventInputs.length === 0);
}
{
  let err;
  try { applyOps(graph([view("V-home")]), [{ op: "record_screenshot", ...ci({ platform: "android" }) }]); } catch (e) { err = e; }
  check("a refusal throws a MutationError with the decision's code", err instanceof MutationError && err.code === "platform_not_applicable" && err.subjectId === "V-home", String(err));
  let missing;
  try { applyOps(graph([]), [{ op: "remove_screenshot", node_id: "V-nope", platform: "web" }]); } catch (e) { missing = e; }
  check("remove_screenshot on an unknown node throws node_not_found", missing instanceof MutationError && missing.code === "node_not_found");
}

// --- cross-check and reducers ----------------------------

const { crossCheckJournal, currentScreenshot, screenshotHistory } = schema;
const created = { id: "01A", ts: "2026-01-01T00:00:00.000Z", type: "node.created", node_id: "V-home", species: "view", title: "Home" };
const recorded = (id, ts, over = {}) => ({ id, ts, type: "screenshot.recorded", node_id: "V-home", platform: "ios", source: "ci", form: "url", url: "https://s/a.png", order: 1, ...over });
const removed = (id, ts) => ({ id, ts, type: "screenshot.removed", node_id: "V-home", platform: "ios" });
const bundle = (metadata, journal) => ({ project: { id: "p" }, nodes: [{ ...view("V-home"), metadata }], edges: [], journal });
const untracked = (findings) => findings.find((f) => f.rule === "screenshot-untracked");

check("slot equals last event: no diagnostic", untracked(crossCheckJournal(bundle({ platformScreenshots: { ios: "https://s/a.png" } }, [created, recorded("01B", "2026-01-02T00:00:00.000Z")]))) === undefined);
{
  const f = untracked(crossCheckJournal(bundle({ platformScreenshots: { ios: "https://s/other.png" } }, [created, recorded("01B", "2026-01-02T00:00:00.000Z")])));
  check("slot differs from last event: a warning naming both", f && f.severity === "warning" && /other\.png/.test(f.message) && /a\.png/.test(f.message), JSON.stringify(f));
}
{
  const f = untracked(crossCheckJournal(bundle({ platformScreenshots: { ios: "https://s/a.png" } }, [created, recorded("01B", "2026-01-02T00:00:00.000Z"), removed("01C", "2026-01-03T00:00:00.000Z")])));
  check("slot present after a removal: a warning", f && f.severity === "warning", JSON.stringify(f));
}
check("slot with no event: no diagnostic (legacy)", untracked(crossCheckJournal(bundle({ platformScreenshots: { ios: "https://s/legacy.png" } }, [created]))) === undefined);
check("a data-form event with a filled slot: no diagnostic", untracked(crossCheckJournal(bundle({ platformScreenshots: { ios: "data:image/png;base64,AAAA" } }, [created, recorded("01B", "2026-01-02T00:00:00.000Z", { form: "data", url: undefined })]))) === undefined);
{
  const f = untracked(crossCheckJournal(bundle({}, [created, recorded("01B", "2026-01-02T00:00:00.000Z", { form: "data", url: undefined })])));
  check("a data-form event with an empty slot: a warning", f && f.severity === "warning", JSON.stringify(f));
}
{
  const events = [created, recorded("01B", "2026-01-02T00:00:00.000Z"), removed("01C", "2026-01-03T00:00:00.000Z"), recorded("01D", "2026-01-04T00:00:00.000Z", { url: "https://s/b.png" })];
  const history = screenshotHistory(events, "V-home", "ios");
  check("screenshotHistory keeps every screenshot event in order", history.map((e) => e.id).join(",") === "01B,01C,01D", JSON.stringify(history.map((e) => e.id)));
  check("currentScreenshot is the last recorded", currentScreenshot(events, "V-home", "ios").id === "01D");
  check("currentScreenshot is null after a removal", currentScreenshot(events.slice(0, 3), "V-home", "ios") === null);
  check("currentScreenshot is undefined with no history", currentScreenshot([created], "V-home", "ios") === undefined);
}

// --- web formats: a slot is a platform, or one format of web (spec 2026-12-20 decisions 2 and 3) ---

{
  const { slotKeyOf, parseSlotKey } = schema;
  check("a plain slot keys by its platform id", slotKeyOf({ platform: "ios", format: null }) === "ios");
  check("a web format slot keys as web:<format>", slotKeyOf({ platform: "web", format: "mobile" }) === "web:mobile");
  const parsed = parseSlotKey("web:desktop");
  check("parseSlotKey reads a format key", parsed && parsed.platform === "web" && parsed.format === "desktop", JSON.stringify(parsed));
  const plain = parseSlotKey("android");
  check("parseSlotKey reads a platform key", plain && plain.platform === "android" && plain.format === null, JSON.stringify(plain));
  check("parseSlotKey refuses an unknown format key", parseSlotKey("web:tablet") === null);
  check("parseSlotKey refuses a format on another platform", parseSlotKey("ios:mobile") === null);
  check("parseSlotKey refuses a non-string", parseSlotKey(42) === null && parseSlotKey(undefined) === null && parseSlotKey(null) === null);
}

{
  for (const [label, over] of [
    ["a format on ios", { platform: "ios", format: "mobile" }],
    ["an unknown format", { platform: "web", format: "tablet" }],
    ["__proto__", { platform: "web", format: "__proto__" }],
    ["constructor", { platform: "web", format: "constructor" }],
    ["null", { platform: "web", format: null }],
    ["a number", { platform: "web", format: 3 }],
  ]) {
    const d = decideScreenshot(view("V-home"), ci(over));
    check(`decideScreenshot refuses ${label} as format_not_applicable`, d.kind === "refuse" && d.code === "format_not_applicable", JSON.stringify(d));
    let err;
    try { applyOps(graph([view("V-home")]), [{ op: "record_screenshot", ...ci(over) }]); } catch (e) { err = e; }
    check(`applyOps record_screenshot throws format_not_applicable for ${label}`, err instanceof MutationError && err.code === "format_not_applicable" && err.subjectId === "V-home", String(err));
    let errRm;
    try { applyOps(graph([view("V-home", { metadata: { platformScreenshots: { ios: "https://s/a.png", web: "https://s/w.png" } } })]), [{ op: "remove_screenshot", node_id: "V-home", platform: over.platform, format: over.format }]); } catch (e) { errRm = e; }
    check(`applyOps remove_screenshot throws format_not_applicable for ${label}`, errRm instanceof MutationError && errRm.code === "format_not_applicable", String(errRm));
  }
  const missing = decideScreenshot(undefined, ci({ platform: "ios", format: "mobile" }));
  check("node_not_found keeps precedence over a bad format", missing.kind === "refuse" && missing.code === "node_not_found", JSON.stringify(missing));
  let missingRm;
  try { applyOps(graph([]), [{ op: "remove_screenshot", node_id: "V-nope", platform: "ios", format: "mobile" }]); } catch (e) { missingRm = e; }
  check("remove_screenshot on an unknown node is node_not_found even with a bad format", missingRm && missingRm.code === "node_not_found", String(missingRm));
  const plainWeb = decideScreenshot(view("V-home"), ci({ platform: "web", format: undefined }));
  check("format undefined is the plain platform slot", plainWeb.kind === "apply", JSON.stringify(plainWeb));
}

{
  // Recording web mobile: its own storage, plain slot untouched, event carries the format.
  const out = applyOps(graph([view("V-home", { metadata: { platformScreenshots: { web: "https://s/plain.png" } } })]), [
    { op: "record_screenshot", ...ci({ platform: "web", format: "mobile", value: "https://s/m.png" }), ts: TS },
  ]);
  const md = out.nodes[0].metadata;
  check("a format shot lands in webFormatScreenshots", md.webFormatScreenshots.mobile === "https://s/m.png", JSON.stringify(md));
  const meta = md.webFormatScreenshotMeta.mobile;
  check("a format shot writes its meta and watermark", meta.ts === TS && meta.source === "ci" && meta.order === 10 && meta.ci_order === 10, JSON.stringify(meta));
  check("a format shot leaves platformScreenshots untouched", md.platformScreenshots.web === "https://s/plain.png" && md.platformScreenshotMeta === undefined, JSON.stringify(md));
  const ev = out.eventInputs.find((e) => e.type === "screenshot.recorded");
  check("a format shot emits screenshot.recorded with its format", ev && ev.payload.platform === "web" && ev.payload.format === "mobile" && ev.payload.url === "https://s/m.png", JSON.stringify(ev));
  const made = makeEvent("screenshot.recorded", ev.payload);
  check("a format event survives makeEvent", made.format === "mobile");
  const flat = applyOps(graph([view("V-home")]), [{ op: "record_screenshot", ...ci({ platform: "web" }), ts: TS }]);
  const flatEv = flat.eventInputs.find((e) => e.type === "screenshot.recorded");
  check("an event without a format has no format key", !("format" in flatEv.payload), JSON.stringify(flatEv));
  check("the plain slot adds no empty webFormat objects", !("webFormatScreenshots" in flat.nodes[0].metadata) && !("webFormatScreenshotMeta" in flat.nodes[0].metadata), JSON.stringify(flat.nodes[0].metadata));
  const undef = applyOps(graph([view("V-home")]), [{ op: "record_screenshot", ...ci({ platform: "web", format: undefined }), ts: TS }]);
  const undefEv = undef.eventInputs.find((e) => e.type === "screenshot.recorded");
  check("format: undefined on the op adds no format key to the event", !("format" in undefEv.payload) && !("webFormatScreenshots" in undef.nodes[0].metadata));
}

{
  // Each format has its own watermark; the plain slot has its own too.
  const first = applyOps(graph([view("V-home")]), [{ op: "record_screenshot", ...ci({ platform: "web", format: "mobile", order: 10 }), ts: TS }]);
  const second = applyOps(graph(first.nodes), [{ op: "record_screenshot", ...ci({ platform: "web", format: "desktop", order: 5, value: "https://s/d.png" }), ts: TS }]);
  const md = second.nodes[0].metadata;
  check("a lower CI order on the other format still applies", md.webFormatScreenshots.desktop === "https://s/d.png" && md.webFormatScreenshots.mobile === "https://s/a.png", JSON.stringify(md));
  check("each format keeps its own watermark", md.webFormatScreenshotMeta.mobile.ci_order === 10 && md.webFormatScreenshotMeta.desktop.ci_order === 5, JSON.stringify(md.webFormatScreenshotMeta));
  const stale = decideScreenshot(second.nodes[0], ci({ platform: "web", format: "mobile", order: 5, value: "https://s/old.png" }));
  check("a lower CI order on the same format is stale_order", stale.kind === "skip" && stale.reason === "stale_order", JSON.stringify(stale));
  const plainFresh = decideScreenshot(second.nodes[0], ci({ platform: "web", order: 1, value: "https://s/p.png" }));
  check("the plain web slot ignores the format watermarks", plainFresh.kind === "apply", JSON.stringify(plainFresh));
  const unchanged = decideScreenshot(second.nodes[0], ci({ platform: "web", format: "desktop", order: 6, value: "https://s/d.png" }));
  check("the same value on a format skips unchanged", unchanged.kind === "skip" && unchanged.reason === "unchanged", JSON.stringify(unchanged));

  // Removal clears one format and keeps its watermark; the other format and the plain slot stay.
  const withPlain = view("V-home", { metadata: { ...md, platformScreenshots: { web: "https://s/plain.png" } } });
  const rm = applyOps(graph([withPlain]), [{ op: "remove_screenshot", node_id: "V-home", platform: "web", format: "mobile" }]);
  const rmd = rm.nodes[0].metadata;
  check("removing mobile clears only mobile", rmd.webFormatScreenshots.mobile === undefined && rmd.webFormatScreenshots.desktop === "https://s/d.png" && rmd.platformScreenshots.web === "https://s/plain.png", JSON.stringify(rmd));
  check("removing mobile keeps its ci_order", JSON.stringify(rmd.webFormatScreenshotMeta.mobile) === JSON.stringify({ ci_order: 10 }), JSON.stringify(rmd.webFormatScreenshotMeta));
  const rmEv = rm.eventInputs.find((e) => e.type === "screenshot.removed");
  check("removing a format emits screenshot.removed with the format", rmEv && rmEv.payload.platform === "web" && rmEv.payload.format === "mobile", JSON.stringify(rmEv));
  const rmAgain = applyOps(graph(rm.nodes), [{ op: "remove_screenshot", node_id: "V-home", platform: "web", format: "mobile" }]);
  check("removing an empty format slot is a no-op", rmAgain.eventInputs.length === 0);
  const rmPlain = applyOps(graph([withPlain]), [{ op: "remove_screenshot", node_id: "V-home", platform: "web" }]);
  check("removing the plain slot leaves the format shots", rmPlain.nodes[0].metadata.webFormatScreenshots.mobile === "https://s/a.png" && rmPlain.nodes[0].metadata.platformScreenshots.web === undefined);
  const rmPlainEv = rmPlain.eventInputs.find((e) => e.type === "screenshot.removed");
  check("removing the plain slot emits no format key", rmPlainEv && !("format" in rmPlainEv.payload), JSON.stringify(rmPlainEv));
  const noWeb = view("V-home", { platforms: ["ios"], metadata: { webFormatScreenshots: { mobile: "https://s/a.png" } } });
  const cleared = applyOps(graph([noWeb]), [{ op: "remove_screenshot", node_id: "V-home", platform: "web", format: "mobile" }]);
  check("a format slot can be cleared after web is dropped from platforms", cleared.nodes[0].metadata.webFormatScreenshots.mobile === undefined && cleared.eventInputs.length === 1);
}

{
  // History reducers: a slot is a platform, or one format of web.
  const mobile = (id, ts, over = {}) => recorded(id, ts, { platform: "web", format: "mobile", url: "https://s/m.png", ...over });
  const plainWeb = (id, ts, over = {}) => recorded(id, ts, { platform: "web", url: "https://s/w.png", ...over });
  const events = [created, mobile("01B", "2026-01-02T00:00:00.000Z"), plainWeb("01C", "2026-01-03T00:00:00.000Z"), mobile("01D", "2026-01-04T00:00:00.000Z", { url: "https://s/m2.png" })];
  check("the plain web slot ignores a later mobile event", currentScreenshot(events.slice(0, 3), "V-home", "web").id === "01C" && currentScreenshot(events, "V-home", "web").id === "01C");
  check("the mobile slot ignores a later plain event", currentScreenshot([...events.slice(0, 2), events[2]], "V-home", "web", "mobile").id === "01B");
  check("currentScreenshot reads the last mobile event", currentScreenshot(events, "V-home", "web", "mobile").id === "01D");
  check("screenshotHistory is per slot", screenshotHistory(events, "V-home", "web").map((e) => e.id).join() === "01C" && screenshotHistory(events, "V-home", "web", "mobile").map((e) => e.id).join() === "01B,01D");
  check("a slot with no event is undefined", currentScreenshot(events, "V-home", "web", "desktop") === undefined);
  const gone = [...events, { id: "01E", ts: "2026-01-05T00:00:00.000Z", type: "screenshot.removed", node_id: "V-home", platform: "web", format: "mobile" }];
  check("removing mobile nulls mobile only", currentScreenshot(gone, "V-home", "web", "mobile") === null && currentScreenshot(gone, "V-home", "web").id === "01C");
  const { reduceScreenshotSlots } = schema;
  const slots = reduceScreenshotSlots(events.slice().sort((a, b) => (a.ts < b.ts ? -1 : 1))).get("V-home");
  check("reduceScreenshotSlots keys a format as web:<format> and a plain slot by platform", slots.get("web:mobile").id === "01D" && slots.get("web").id === "01C" && slots.size === 2, JSON.stringify([...slots.keys()]));
  // Events that belong to no slot.
  const junk = [
    created,
    recorded("01X", "2026-01-02T00:00:00.000Z", { platform: "web", format: "tablet" }),
    recorded("01Y", "2026-01-02T00:00:01.000Z", { platform: "ios", format: "mobile" }),
    recorded("01Z", "2026-01-02T00:00:02.000Z", { platform: "web", format: null }),
    recorded("01W", "2026-01-02T00:00:03.000Z", { platform: "web", format: "__proto__" }),
  ];
  const junkSlots = reduceScreenshotSlots(junk).get("V-home");
  check("an unknown or misplaced format belongs to no slot", junkSlots === undefined || junkSlots.size === 0, JSON.stringify(junkSlots && [...junkSlots.keys()]));
  check("a bad-format event is invisible to the plain slots too", currentScreenshot(junk, "V-home", "web") === undefined && currentScreenshot(junk, "V-home", "ios") === undefined && screenshotHistory(junk, "V-home", "ios").length === 0);
}

{
  // Cross-check: only the disagreeing slot warns, at its own path.
  const mobile = recorded("01B", "2026-01-02T00:00:00.000Z", { platform: "web", format: "mobile", url: "https://s/m.png" });
  const plainWeb = recorded("01C", "2026-01-02T00:00:01.000Z", { platform: "web", url: "https://s/w.png" });
  const agree = { platformScreenshots: { web: "https://s/w.png" }, webFormatScreenshots: { mobile: "https://s/m.png" } };
  check("format and plain slots that agree: no diagnostic", crossCheckJournal(bundle(agree, [created, mobile, plainWeb])).filter((f) => f.rule === "screenshot-untracked").length === 0);
  const findings = crossCheckJournal(bundle({ ...agree, webFormatScreenshots: { mobile: "https://s/other.png" } }, [created, mobile, plainWeb])).filter((f) => f.rule === "screenshot-untracked");
  check("only the disagreeing format slot warns, at webFormatScreenshots.mobile", findings.length === 1 && findings[0].path === "nodes[0].metadata.webFormatScreenshots.mobile" && findings[0].severity === "warning" && /other\.png/.test(findings[0].message) && /m\.png/.test(findings[0].message), JSON.stringify(findings));
  const plainOnly = crossCheckJournal(bundle({ ...agree, platformScreenshots: { web: "https://s/other.png" } }, [created, mobile, plainWeb])).filter((f) => f.rule === "screenshot-untracked");
  check("only the disagreeing plain slot warns, at platformScreenshots.web", plainOnly.length === 1 && plainOnly[0].path === "nodes[0].metadata.platformScreenshots.web", JSON.stringify(plainOnly));
  const emptyFormat = crossCheckJournal(bundle({ platformScreenshots: { web: "https://s/w.png" } }, [created, mobile, plainWeb])).filter((f) => f.rule === "screenshot-untracked");
  check("an event for a format whose slot is empty warns", emptyFormat.length === 1 && emptyFormat[0].path === "nodes[0].metadata.webFormatScreenshots.mobile", JSON.stringify(emptyFormat));
  const removedMobile = { id: "01D", ts: "2026-01-03T00:00:00.000Z", type: "screenshot.removed", node_id: "V-home", platform: "web", format: "mobile" };
  const afterRemoval = crossCheckJournal(bundle({ platformScreenshots: { web: "https://s/w.png" } }, [created, mobile, plainWeb, removedMobile])).filter((f) => f.rule === "screenshot-untracked");
  check("a removed format with an empty slot: no diagnostic", afterRemoval.length === 0, JSON.stringify(afterRemoval));
  const legacy = crossCheckJournal(bundle({ webFormatScreenshots: { mobile: "https://s/legacy.png" } }, [created])).filter((f) => f.rule === "screenshot-untracked");
  check("a format slot with no event is legacy: no diagnostic", legacy.length === 0);
  const junk = recorded("01X", "2026-01-02T00:00:02.000Z", { platform: "web", format: "tablet", url: "https://s/t.png" });
  const silent = crossCheckJournal(bundle({ platformScreenshots: { web: "https://s/w.png" }, webFormatScreenshots: { mobile: "https://s/m.png" } }, [created, mobile, plainWeb, junk])).filter((f) => f.rule === "screenshot-untracked");
  check("an event with an unknown format makes the cross-check no noise", silent.length === 0, JSON.stringify(silent));
}

{
  // The resolver: which shots a view is expected to have, read one, choose a cover.
  const { platformSlots, shotSlotsOf, shotAt, filledSlots, coverShotOf, slotKeyOf } = schema;
  const keys = (slots) => slots.map(slotKeyOf).join();
  const both = { id: "web-app", title: "Web app", platforms: ["web", "ios"], web_formats: ["mobile", "desktop"] };
  const noFormats = { id: "web-app", title: "Web app", platforms: ["web", "ios"] };

  check("platformSlots expands web in place, one slot per format", keys(platformSlots(["web", "ios"], ["mobile", "desktop"])) === "web:mobile,web:desktop,ios");
  check("platformSlots keeps the plain web slot when there are no formats", keys(platformSlots(["web", "ios"], [])) === "web,ios");
  check("platformSlots leaves other platforms plain whatever the formats", keys(platformSlots(["ios", "android"], ["mobile"])) === "ios,android");

  const node = (platforms, metadata = {}) => ({ platforms, metadata });
  check("shotSlotsOf with both formats: web:mobile, web:desktop, ios", keys(shotSlotsOf(node(["web", "ios"]), both)) === "web:mobile,web:desktop,ios");
  check("shotSlotsOf with no product: web, ios", keys(shotSlotsOf(node(["web", "ios"]), null)) === "web,ios" && keys(shotSlotsOf(node(["web", "ios"]), undefined)) === "web,ios");
  check("shotSlotsOf with a product that declares no formats: web, ios", keys(shotSlotsOf(node(["web", "ios"]), noFormats)) === "web,ios");
  check("shotSlotsOf drops a platform outside the product's menu", keys(shotSlotsOf(node(["web", "android"]), both)) === "web:mobile,web:desktop");
  check("shotSlotsOf follows the platform order, web expanded where web sits", keys(shotSlotsOf(node(["web", "ios", "android"]), { ...both, platforms: ["web", "ios", "android"] })) === "web:mobile,web:desktop,ios,android");
  check("shotSlotsOf formats come out in FORMAT_IDS order whatever the product wrote", keys(shotSlotsOf(node(["web"]), { ...both, web_formats: ["desktop", "mobile"] })) === "web:mobile,web:desktop");

  const web = { platform: "web", format: null };
  const webMobile = { platform: "web", format: "mobile" };
  const webDesktop = { platform: "web", format: "desktop" };
  const ios = { platform: "ios", format: null };
  const full = node(["web", "ios"], {
    platformScreenshots: { web: "plain.png", ios: "ios.png", android: "" },
    webFormatScreenshots: { mobile: "m.png", desktop: "" },
  });
  check("shotAt reads a plain slot", shotAt(full, ios) === "ios.png" && shotAt(full, web) === "plain.png");
  check("shotAt reads a format slot, apart from the plain one", shotAt(full, webMobile) === "m.png");
  check("an empty string is no shot", shotAt(full, webDesktop) === undefined && shotAt(full, { platform: "android", format: null }) === undefined);
  check("shotAt on a node with no metadata is undefined", shotAt(node(["web"], undefined), web) === undefined && shotAt({ platforms: ["web"] }, web) === undefined);
  for (const [label, metadata] of [
    ["null maps", { platformScreenshots: null, webFormatScreenshots: null }],
    ["array maps", { platformScreenshots: ["x"], webFormatScreenshots: ["x"] }],
    ["string maps", { platformScreenshots: "web", webFormatScreenshots: "mobile" }],
    ["non-string values", { platformScreenshots: { web: 3, ios: {}, android: true }, webFormatScreenshots: { mobile: 1, desktop: ["a"] } }],
    ["unknown keys only", { platformScreenshots: { tv: "tv.png", __proto__: "x" }, webFormatScreenshots: { tablet: "t.png" } }],
  ]) {
    let result;
    try { result = { filled: filledSlots(node(["web", "ios"], metadata)), cover: coverShotOf(node(["web", "ios"], metadata), both), at: shotAt(node(["web"], metadata), webMobile) }; } catch (e) { result = e; }
    check(`malformed metadata (${label}) degrades to no shot and never throws`, !(result instanceof Error) && result.filled.length === 0 && result.cover === undefined && result.at === undefined, String(result));
  }
  check("metadata that is not an object degrades the same way", (() => { try { return filledSlots(node(["web"], "nope")).length === 0 && coverShotOf(node(["web"], 7), both) === undefined; } catch { return false; } })());

  check("filledSlots lists plain platforms first, then formats", keys(filledSlots(full)) === "web,ios,web:mobile", keys(filledSlots(full)));
  check("filledSlots is empty with no shots", filledSlots(node(["web"], {})).length === 0);
  check("filledSlots ignores unknown keys", keys(filledSlots(node([], { platformScreenshots: { tv: "tv.png", ios: "ios.png" }, webFormatScreenshots: { tablet: "t.png", desktop: "d.png" } }))) === "ios,web:desktop");

  const shots = (platformScreenshots, webFormatScreenshots) => node(["web", "ios"], { platformScreenshots, webFormatScreenshots });
  check("cover prefers mobile", coverShotOf(shots({ web: "w.png", ios: "i.png" }, { mobile: "m.png", desktop: "d.png" }), both) === "m.png");
  check("cover falls to desktop without a mobile shot", coverShotOf(shots({ web: "w.png", ios: "i.png" }, { desktop: "d.png" }), both) === "d.png");
  check("cover tries every expected slot before an unfiled one: ios beats an unfiled web shot", coverShotOf(shots({ web: "w.png", ios: "i.png" }, {}), both) === "i.png");
  check("cover falls back to an unfiled web shot once no expected slot has one", coverShotOf(node(["web"], { platformScreenshots: { web: "w.png" } }), both) === "w.png");
  check("cover falls back to a shot on a platform outside the menu", coverShotOf(node(["web"], { platformScreenshots: { android: "a.png" } }), both) === "a.png");
  check("an unfiled web shot comes before a stored shot on another platform (filledSlots order)", coverShotOf(node(["ios"], { platformScreenshots: { web: "w.png", android: "a.png" } }), { ...both, platforms: ["ios"] }) === "w.png");
  check("cover skips an empty expected slot", coverShotOf(shots({ ios: "i.png" }, { mobile: "" }), both) === "i.png");
  check("cover is undefined with none", coverShotOf(shots({}, {}), both) === undefined && coverShotOf(node(["web"], {}), null) === undefined);
  check("with no product, cover reads the plain web slot, not a format", coverShotOf(node(["web"], { platformScreenshots: { web: "w.png" }, webFormatScreenshots: { mobile: "m.png" } }), null) === "w.png");
  // The cover follows the node's own declared platform order (web expanded in place), so a
  // project with no formats keeps the cover it always had; shotSlotsOf's own order is unchanged.
  const iosWeb = (platforms, metadata) => node(platforms, metadata);
  const both2 = { platformScreenshots: { web: "w.png", ios: "i.png" } };
  check("declared order: ['ios','web'] with both shots covers with iOS", coverShotOf(iosWeb(["ios", "web"], both2), noFormats) === "i.png");
  check("declared order: ['web','ios'] with both shots covers with web", coverShotOf(iosWeb(["web", "ios"], both2), noFormats) === "w.png");
  check("declared order: ['ios','web'] with formats and an iOS shot still covers with iOS", coverShotOf(iosWeb(["ios", "web"], { ...both2, webFormatScreenshots: { mobile: "m.png" } }), both) === "i.png");
  check("declared order: ['ios','web'] with formats and no iOS shot covers with mobile", coverShotOf(iosWeb(["ios", "web"], { webFormatScreenshots: { mobile: "m.png", desktop: "d.png" } }), both) === "m.png");
  check("declared order: a platform outside the menu is not expected, but still the last resort", coverShotOf(iosWeb(["android", "web"], { platformScreenshots: { android: "a.png" }, webFormatScreenshots: { desktop: "d.png" } }), both) === "d.png");
  check("shotSlotsOf keeps PLATFORM_IDS order whatever the node declares", keys(shotSlotsOf(node(["ios", "web"]), both)) === "web:mobile,web:desktop,ios");
  check("a repeated or malformed platforms array never throws and still finds a stored shot", (() => {
    try {
      return coverShotOf(iosWeb(["ios", "ios", "web", 7, null], both2), noFormats) === "i.png"
        && coverShotOf(iosWeb("nope", both2), noFormats) === "w.png"
        && coverShotOf(iosWeb(undefined, both2), both) === "w.png";
    } catch { return false; }
  })());
}

{
  // formatRefusal runs before any validation, on whatever JSON the route received: its message stays short.
  const { formatRefusal } = schema;
  const small = formatRefusal("web", "tablet");
  check("formatRefusal still names a short bad value", small && small.code === "format_not_applicable" && small.message.includes('"tablet"'), JSON.stringify(small));
  check("formatRefusal names a platform that has no formats", /ios has no screen formats/.test(formatRefusal("ios", "mobile").message));
  for (const [label, value] of [
    ["a very long string", "x".repeat(100000)],
    ["a very long string of escapes", '"\n'.repeat(50000)],
    ["a very large array", Array.from({ length: 20000 }, (_, i) => `item-${i}`)],
    ["a very large object", Object.fromEntries(Array.from({ length: 20000 }, (_, i) => [`key-${i}`, i]))],
    ["a bigint", 12345678901234567890n],
    ["a circular object", (() => { const o = {}; o.self = o; return o; })()],
  ]) {
    let refusal;
    try { refusal = formatRefusal("web", value); } catch (e) { refusal = e; }
    check(`formatRefusal bounds its message for ${label}`, refusal && refusal.code === "format_not_applicable" && typeof refusal.message === "string" && refusal.message.length <= 200, refusal instanceof Error ? String(refusal) : String(refusal && refusal.message.length));
  }
}

{
  // An event whose platform is no platform id belongs to no slot, with or without a format.
  const { reduceScreenshotSlots, currentScreenshot, screenshotHistory } = schema;
  const odd = [created, recorded("01P", "2026-01-02T00:00:00.000Z", { platform: "playstation" }), recorded("01Q", "2026-01-02T00:00:01.000Z", { platform: "playstation", format: "mobile" })];
  const slots = reduceScreenshotSlots(odd).get("V-home");
  check("an event for an unknown platform belongs to no slot", slots === undefined || slots.size === 0, JSON.stringify(slots && [...slots.keys()]));
  check("an unknown-platform event is invisible to every known slot", currentScreenshot(odd, "V-home", "ios") === undefined && screenshotHistory(odd, "V-home", "web").length === 0);
}

if (failures > 0) process.exit(1);
console.log("All screenshot checks passed.");
