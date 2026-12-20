#!/usr/bin/env node

/**
 * The pure core behind `POST /api/graph/projects/{id}/screenshots` (screenshot
 * events, part 2): lib/services/graph/screenshots.ts. DB-free like the live
 * planner — `parseScreenshotEntries` is shape validation, `planScreenshots`
 * takes the nodes as an argument and defers every decision to
 * `decideScreenshot` (@arkaik/schema), so the door and `applyOps` cannot
 * disagree. Assertions by identity, never by count.
 */

const { loadScreenshots } = require("./load-screenshots");
const { parseScreenshotEntries, planScreenshots } = loadScreenshots();

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`PASS: ${name}`);
  else { failures++; console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`); }
}

const view = (id, extra = {}) => ({ id, project_id: "p", species: "view", title: id, status: "live", platforms: ["web", "ios"], ...extra });
const entry = (over = {}) => ({ node_id: "V-home", platform: "ios", url: "https://s/a.png", commit: "c1", order: 10, ...over });
const isError = (r) => !Array.isArray(r) && typeof r.error === "string";

// --- parseScreenshotEntries ---------------------------------------------------
{
  const ok = parseScreenshotEntries({ entries: [entry({ detail: "HomeTest.default" })] });
  check("a full entry parses", Array.isArray(ok) && ok[0].node_id === "V-home" && ok[0].order === 10 && ok[0].detail === "HomeTest.default", JSON.stringify(ok));
}
check("a non-object body is an error", isError(parseScreenshotEntries(null)) && isError(parseScreenshotEntries([])));
check("an empty entries array is an error", isError(parseScreenshotEntries({ entries: [] })));
{
  const many = Array.from({ length: 101 }, (_, i) => entry({ node_id: `V-${i}` }));
  check("more than 100 entries is an error", isError(parseScreenshotEntries({ entries: many })));
}
check("platform is required", isError(parseScreenshotEntries({ entries: [{ node_id: "V-home", url: "https://s/a.png", commit: "c1", order: 1 }] })));
check("url is required", isError(parseScreenshotEntries({ entries: [{ node_id: "V-home", platform: "ios", commit: "c1", order: 1 }] })));
check("commit is required (a ci shot without provenance is worthless)", isError(parseScreenshotEntries({ entries: [entry({ commit: undefined })] })));
check("order is required and an integer", isError(parseScreenshotEntries({ entries: [entry({ order: undefined })] })) && isError(parseScreenshotEntries({ entries: [entry({ order: 1.5 })] })));
check("an unknown key is refused", isError(parseScreenshotEntries({ entries: [entry({ source: "manual" })] })));
check("a repeated (node_id, platform) pair is refused", isError(parseScreenshotEntries({ entries: [entry(), entry({ url: "https://s/b.png" })] })));
check("detail is capped at 2000 characters", isError(parseScreenshotEntries({ entries: [entry({ detail: "x".repeat(2001) })] })));

// --- planScreenshots ----------------------------------------------------------
{
  const plan = planScreenshots([view("V-home")], [entry()]);
  check("a fresh slot applies", plan.ok && plan.applied.find((a) => a.node_id === "V-home" && a.platform === "ios") !== undefined, JSON.stringify(plan));
  const op = plan.ok && plan.ops.find((o) => o.op === "record_screenshot");
  check("the op is a record_screenshot with source ci and form url", op && op.source === "ci" && op.form === "url" && op.value === "https://s/a.png" && op.order === 10 && op.commit === "c1", JSON.stringify(op));
}
{
  const plan = planScreenshots([view("V-home")], [entry({ node_id: "V-nope" })]);
  check("an unknown node refuses the batch", !plan.ok && plan.refusals.find((r) => r.reason === "unknown_node" && r.index === 0) !== undefined, JSON.stringify(plan));
}
{
  const plan = planScreenshots([view("F-x", { species: "flow" })], [entry({ node_id: "F-x" })]);
  check("a flow refuses not_shot_bearing", !plan.ok && plan.refusals[0].reason === "not_shot_bearing", JSON.stringify(plan));
}
{
  const plan = planScreenshots([view("V-home")], [entry({ platform: "android" })]);
  check("an unlisted platform refuses platform_not_applicable with the list", !plan.ok && plan.refusals[0].reason === "platform_not_applicable" && /web, ios/.test(plan.refusals[0].detail ?? ""), JSON.stringify(plan));
}
{
  const plan = planScreenshots([view("V-home")], [entry({ url: "http://s/a.png" })]);
  check("an http url refuses invalid_url", !plan.ok && plan.refusals[0].reason === "invalid_url", JSON.stringify(plan));
}
{
  const seeded = view("V-home", { metadata: { platformScreenshots: { ios: "https://s/a.png" }, platformScreenshotMeta: { ios: { source: "ci", form: "url", order: 10, ci_order: 10 } } } });
  const stale = planScreenshots([seeded], [entry({ order: 9, url: "https://s/old.png" })]);
  check("a stale order is a skip, not a refusal", stale.ok && stale.skipped.find((s) => s.reason === "stale_order") !== undefined && stale.ops.length === 0, JSON.stringify(stale));
  const same = planScreenshots([seeded], [entry({ order: 11 })]);
  check("an unchanged url is a skip", same.ok && same.skipped.find((s) => s.reason === "unchanged") !== undefined, JSON.stringify(same));
  const mixed = planScreenshots([seeded], [entry({ order: 9 }), entry({ platform: "web", url: "https://s/w.png" })]);
  check("a batch with one skip and one apply applies the one", mixed.ok && mixed.ops.length === 1 && mixed.applied[0].platform === "web" && mixed.skipped[0].platform === "ios", JSON.stringify(mixed));
}
{
  const plan = planScreenshots([view("V-home")], [entry(), entry({ node_id: "V-nope", platform: "web" })]);
  check("one refusal refuses the whole batch", !plan.ok && plan.refusals.length === 1 && plan.refusals[0].node_id === "V-nope");
}

// --- format (web screen formats, docs/superpowers/specs/2026-12-20-web-screen-formats-design.md) ---
{
  const ok = parseScreenshotEntries({ entries: [entry({ platform: "web", format: "mobile" }), entry({ platform: "web", format: "desktop", url: "https://s/d.png" })] });
  check("two formats of one node and platform parse side by side", Array.isArray(ok) && ok.length === 2 && ok[0].format === "mobile" && ok[1].format === "desktop", JSON.stringify(ok));
  const plain = parseScreenshotEntries({ entries: [entry()] });
  check("an entry without format parses without the key", Array.isArray(plain) && !("format" in plain[0]), JSON.stringify(plain));
}
{
  const dup = parseScreenshotEntries({ entries: [entry({ platform: "web", format: "mobile" }), entry({ platform: "web", format: "mobile", url: "https://s/b.png" })] });
  check("a repeated format slot is refused naming the slot", isError(dup) && /repeats V-home@web:mobile/.test(dup.error), JSON.stringify(dup));
  const plainDup = parseScreenshotEntries({ entries: [entry(), entry({ url: "https://s/b.png" })] });
  check("a repeat without a format keeps the original sentence word for word", isError(plainDup) && plainDup.error === "entries[1] repeats V-home@ios; each (node_id, platform) pair may appear once", JSON.stringify(plainDup));
  check("a repeat with a format uses the slot wording", isError(dup) && dup.error === "entries[1] repeats V-home@web:mobile; each (node_id, platform or platform:format) slot may appear once", JSON.stringify(dup));
  const plainAndFormat = parseScreenshotEntries({ entries: [entry({ platform: "web" }), entry({ platform: "web", format: "mobile", url: "https://s/b.png" })] });
  check("the plain web slot and a web format are different slots", Array.isArray(plainAndFormat), JSON.stringify(plainAndFormat));
}
{
  // A format on a non-web platform is the plan's refusal (with its index), so it must not collide with web:mobile at parse time.
  const r = parseScreenshotEntries({ entries: [entry({ platform: "ios", format: "mobile" }), entry({ platform: "web", format: "mobile", url: "https://s/b.png" })] });
  check("ios + mobile does not shadow web + mobile in the repeat check", Array.isArray(r), JSON.stringify(r));
}
for (const bad of ["tablet", "__proto__", "", null, 7, ["mobile"], {}]) {
  const r = parseScreenshotEntries({ entries: [entry({ platform: "web", format: bad })] });
  check(`format ${JSON.stringify(bad)} is a shape error`, isError(r) && /entries\[0\]\.format/.test(r.error), JSON.stringify(r));
}
{
  const plan = planScreenshots([view("V-home")], [
    entry({ platform: "web", format: "mobile", url: "https://s/m.png" }),
    entry({ platform: "web", format: "desktop", url: "https://s/d.png" }),
  ]);
  check("mobile and desktop for one node in one batch both apply", plan.ok && plan.applied.length === 2 && plan.ops.length === 2, JSON.stringify(plan));
  check("applied names the format", plan.ok && plan.applied[0].format === "mobile" && plan.applied[1].format === "desktop", JSON.stringify(plan));
  check("the ops carry the format", plan.ok && plan.ops[0].format === "mobile" && plan.ops[1].format === "desktop", JSON.stringify(plan));
}
{
  const plan = planScreenshots([view("V-home")], [entry({ platform: "ios", format: "mobile" })]);
  check("ios with a format refuses the batch format_not_applicable, naming the format", !plan.ok && plan.refusals[0].reason === "format_not_applicable" && plan.refusals[0].format === "mobile" && plan.refusals[0].index === 0, JSON.stringify(plan));
}
{
  const plan = planScreenshots([view("V-home")], [entry({ platform: "web", format: "mobile", url: "https://s/m.png" }), entry({ platform: "ios", format: "desktop" })]);
  check("one bad format refuses the whole batch", !plan.ok && plan.refusals.length === 1 && plan.refusals[0].index === 1, JSON.stringify(plan));
}
{
  const plan = planScreenshots([view("V-home")], [entry(), entry({ platform: "web", url: "https://s/w.png" })]);
  check("entries without format produce ops, applied and refusals without the key", plan.ok && plan.ops.every((o) => !("format" in o)) && plan.applied.every((a) => !("format" in a)), JSON.stringify(plan));
  const refused = planScreenshots([view("V-home")], [entry({ platform: "android" })]);
  check("a refusal without a format carries no format key", !refused.ok && !("format" in refused.refusals[0]), JSON.stringify(refused));
}
{
  const seeded = view("V-home", { metadata: { webFormatScreenshots: { mobile: "https://s/m.png" }, webFormatScreenshotMeta: { mobile: { source: "ci", form: "url", order: 10, ci_order: 10 } } } });
  const stale = planScreenshots([seeded], [entry({ platform: "web", format: "mobile", order: 9, url: "https://s/old.png" })]);
  check("a stale mobile shot is a skip naming the format, desktop is untouched", stale.ok && stale.skipped[0].reason === "stale_order" && stale.skipped[0].format === "mobile" && stale.ops.length === 0, JSON.stringify(stale));
  const desktop = planScreenshots([seeded], [entry({ platform: "web", format: "desktop", order: 1, url: "https://s/d.png" })]);
  check("desktop has its own watermark: order 1 applies though mobile sits at 10", desktop.ok && desktop.ops.length === 1, JSON.stringify(desktop));
  const same = planScreenshots([seeded], [entry({ platform: "web", format: "mobile", order: 11, url: "https://s/m.png" })]);
  check("the same mobile url is an unchanged skip naming the format", same.ok && same.skipped[0].reason === "unchanged" && same.skipped[0].format === "mobile", JSON.stringify(same));
}

if (failures === 0) console.log("All screenshot door checks passed.");
process.exit(failures > 0 ? 1 : 0);
