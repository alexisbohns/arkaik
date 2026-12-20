#!/usr/bin/env node

/**
 * `renderEventLine` (packages/cli/src/lib/render-event.ts), the screenshot
 * lines: a web format shows in the slot (`[web:mobile]`) so mobile and desktop
 * read differently, an event without one prints exactly as before, and a
 * hand-edited stored format never throws.
 */

const { build } = require("esbuild");
const { mkdirSync, rmSync } = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");
const ENTRY = path.join(ROOT, "packages", "cli", "src", "lib", "render-event.ts");
const TEST_BUILD_DIR = path.join(ROOT, "packages", "cli", ".test-build-render-event");
const OUTFILE = path.join(TEST_BUILD_DIR, "render-event.mjs");

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`PASS: ${name}`);
  else { failures++; console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`); }
}

const event = (type, extra = {}) => ({ id: "01A", ts: "2026-01-01T00:00:00.000Z", type, node_id: "V-home", platform: "web", ...extra });

async function main() {
  mkdirSync(TEST_BUILD_DIR, { recursive: true });
  await build({ entryPoints: [ENTRY], outfile: OUTFILE, bundle: true, platform: "node", target: "node18", format: "esm", legalComments: "none" });
  const { renderEventLine } = await import(pathToFileURL(OUTFILE).href);

  check("recorded: a plain platform keeps its line", renderEventLine(event("screenshot.recorded")) === "V-home: screenshot recorded [web]");
  check("removed: a plain platform keeps its line", renderEventLine(event("screenshot.removed")) === "V-home: screenshot removed [web]");
  check("recorded: a format shows in the slot", renderEventLine(event("screenshot.recorded", { format: "mobile" })) === "V-home: screenshot recorded [web:mobile]");
  check("removed: a format shows in the slot", renderEventLine(event("screenshot.removed", { format: "desktop" })) === "V-home: screenshot removed [web:desktop]");
  check("mobile and desktop read differently", renderEventLine(event("screenshot.recorded", { format: "mobile" })) !== renderEventLine(event("screenshot.recorded", { format: "desktop" })));
  check("an unknown stored format renders as stored, without throwing", renderEventLine(event("screenshot.recorded", { format: "tablet" })) === "V-home: screenshot recorded [web:tablet]");
  let odd;
  try {
    odd = [7, null, {}, ["mobile"]].map((format) => renderEventLine(event("screenshot.recorded", { format })));
  } catch (e) {
    odd = e;
  }
  check("a non-string stored format never throws and falls back to the platform", Array.isArray(odd) && odd.every((line) => line === "V-home: screenshot recorded [web]"), String(odd));
  check("no platform prints no slot", renderEventLine(event("screenshot.recorded", { platform: undefined, format: "mobile" })) === "V-home: screenshot recorded");

  rmSync(TEST_BUILD_DIR, { recursive: true, force: true });
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
