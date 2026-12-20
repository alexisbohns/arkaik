#!/usr/bin/env node

/**
 * `describeJournalEvent` (components/journal/describe-event.ts), the screenshot lines:
 * a History row names the slot, so a mobile and a desktop shot of one view do
 * not read the same.
 */

const { loadAppModule } = require("./load-app-module");
const { describeJournalEvent } = loadAppModule("components/journal/describe-event.ts", "describe-event");

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`PASS: ${name}`);
  else { failures++; console.log(`FAIL: ${name}${detail === undefined ? "" : ` — ${detail}`}`); }
}

const nodesById = new Map([["V-home", { title: "Home" }]]);
const text = (type, over = {}) =>
  describeJournalEvent({ id: "e1", ts: "2026-11-02T10:00:00.000Z", type, node_id: "V-home", platform: "web", source: "ci", ...over }, nodesById).text;

for (const [type, verb] of [["screenshot.recorded", "recorded"], ["screenshot.removed", "removed"]]) {
  check(`${type}: with no format the line stays as it was`, text(type) === `Home: Web screenshot ${verb}`, text(type));
  check(`${type}: another platform stays as it was`, text(type, { platform: "ios" }) === `Home: iOS screenshot ${verb}`);
  check(`${type}: mobile names the slot`, text(type, { format: "mobile" }) === `Home: Web mobile screenshot ${verb}`, text(type, { format: "mobile" }));
  check(`${type}: desktop names the slot`, text(type, { format: "desktop" }) === `Home: Web desktop screenshot ${verb}`, text(type, { format: "desktop" }));
  check(`${type}: an unknown stored format is shown as stored`, text(type, { format: "Tablet" }) === `Home: Web Tablet screenshot ${verb}`, text(type, { format: "Tablet" }));
  for (const format of [null, 7, {}, ["mobile"], ""]) {
    check(`${type}: a malformed format (${JSON.stringify(format)}) reads as the platform`, text(type, { format }) === `Home: Web screenshot ${verb}`, text(type, { format }));
  }
  check(`${type}: no platform never throws`, text(type, { platform: undefined, format: "mobile" }) === `Home: ? screenshot ${verb}`, text(type, { platform: undefined, format: "mobile" }));
}

process.exit(failures > 0 ? 1 : 0);
