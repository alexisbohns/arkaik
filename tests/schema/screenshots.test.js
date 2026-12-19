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

if (failures > 0) process.exit(1);
console.log("All screenshot checks passed.");
