#!/usr/bin/env node

/**
 * `arkaik shot` (packages/cli/src/commands/shot.ts): post a manifest of
 * screenshot URLs to the hosted door, or dual-write them into a repo bundle.
 *
 *  - hosted: `runShot` in-process with a mock httpClient recording every call
 *    (tests/cli/live.test.js's idiom), so the body and exit outcome are
 *    asserted without a network;
 *  - Kommit: the built CLI against a tmpdir bundle + journal (deliverable.test.js's idiom);
 *  - argv errors through the built CLI.
 */

const { build } = require("esbuild");
const { spawnSync } = require("child_process");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } = require("fs");
const { tmpdir } = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");
const CLI = path.join(ROOT, "packages", "cli", "dist", "index.js");
const SHOT_ENTRY = path.join(ROOT, "packages", "cli", "src", "commands", "shot.ts");
const TEST_BUILD_DIR = path.join(ROOT, "packages", "cli", ".test-build-shot");
const SHOT_BUNDLE = path.join(TEST_BUILD_DIR, "shot.mjs");

if (!existsSync(CLI)) {
  console.error(`CLI not built at ${CLI}. Run \`npm run build -w arkaik\` first.`);
  process.exit(1);
}

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`PASS: ${name}`);
  else { failures++; console.log(`FAIL: ${name}${detail ? ` — ${typeof detail === "function" ? detail() : detail}` : ""}`); }
}

function makeMockHttpClient(responder) {
  const calls = [];
  const client = async (url, init) => { calls.push({ url, init }); return responder(url, init, calls.length); };
  client.calls = calls;
  return client;
}
const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

function linkedDir(remote = "https://arkaik.test") {
  const dir = mkdtempSync(path.join(tmpdir(), "arkaik-shot-"));
  mkdirSync(path.join(dir, "docs", "arkaik"), { recursive: true });
  writeFileSync(path.join(dir, "docs", "arkaik", "arkaik.json"), JSON.stringify({ project_id: "prj_test", remote }));
  return dir;
}

const BUNDLE = JSON.stringify({
  schema_version: 3,
  project: { id: "demo", title: "Demo", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" },
  nodes: [{ id: "V-home", project_id: "demo", species: "view", title: "Home", status: "live", platforms: ["web"] }],
  edges: [],
});
const CREATED = JSON.stringify({ id: "01A", ts: "2026-01-01T00:00:00.000Z", type: "node.created", node_id: "V-home", species: "view", title: "Home" });
const MANIFEST = JSON.stringify([{ node_id: "V-home", platform: "web", url: "https://shots.example/home.png", detail: "HomeTest.default" }]);

async function main() {
  mkdirSync(TEST_BUILD_DIR, { recursive: true });
  await build({ entryPoints: [SHOT_ENTRY], outfile: SHOT_BUNDLE, bundle: true, platform: "node", target: "node18", format: "esm", legalComments: "none" });
  const { runShot } = await import(pathToFileURL(SHOT_BUNDLE).href);

  // --- hosted ---------------------------------------------------------------------
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "shots.json"), MANIFEST);
    const http = makeMockHttpClient(() => jsonResponse(200, { version: "2", applied: [{ node_id: "V-home", platform: "web", url: "https://shots.example/home.png" }], skipped: [], events: [] }));
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "412"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("hosted: exits ok", result.ok === true, () => out.join("\n"));
    check("hosted: posts to the screenshots door with a bearer token", http.calls.length === 1 && /\/api\/graph\/projects\/prj_test\/screenshots$/.test(http.calls[0].url) && http.calls[0].init.headers.authorization === "Bearer t", JSON.stringify(http.calls[0]?.url));
    const body = JSON.parse(http.calls[0].init.body);
    check("hosted: the entries carry commit and order from the flags", body.entries[0].node_id === "V-home" && body.entries[0].commit === "abc1234" && body.entries[0].order === 412 && body.entries[0].detail === "HomeTest.default", JSON.stringify(body));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "shots.json"), MANIFEST);
    const http = makeMockHttpClient(() => jsonResponse(422, { error: "refused", refusals: [{ index: 0, node_id: "V-home", platform: "web", reason: "platform_not_applicable", detail: "V-home lists: ios" }] }));
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "1"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("hosted: a refusal is exit 1 naming the entry", result.ok === false && out.some((m) => /V-home@web.*platform_not_applicable/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "shots.json"), MANIFEST);
    const http = makeMockHttpClient(() => jsonResponse(200, { version: "2", applied: [], skipped: [{ index: 0, node_id: "V-home", platform: "web", reason: "stale_order" }], events: [] }));
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "1"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("hosted: a skip is exit 0 and says why", result.ok === true && out.some((m) => /stale_order/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "shots.json"), MANIFEST);
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "1"], { cwd: dir, env: {}, httpClient: makeMockHttpClient(() => jsonResponse(200, {})), log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("hosted: no ARKAIK_TOKEN is exit 1 naming screenshot:append", result.ok === false && out.some((m) => /ARKAIK_TOKEN/.test(m) && /screenshot:append/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "shots.json"), MANIFEST);
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--order", "1"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: makeMockHttpClient(() => jsonResponse(200, {})), log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("hosted: --commit is required", result.ok === false && out.some((m) => /--commit/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }

  // --- hosted: files are uploaded first (hosted screenshot storage, spec 2026-12-19) ---
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 7, 7]);
  const ASSET_URL = `https://arkaik.test/api/graph/projects/prj_test/assets/${"b".repeat(64)}.png`;
  const uploadThenDoor = (uploadStatus = 201) => (url) => /\/assets$/.test(url)
    ? jsonResponse(uploadStatus, uploadStatus === 201 ? { id: `${"b".repeat(64)}.png`, url: ASSET_URL, bytes: PNG.length, content_type: "image/png" } : { error: "insufficient_scope", required: "screenshot:append" })
    : jsonResponse(200, { version: "2", applied: [{ node_id: "V-home", platform: "web", url: ASSET_URL }], skipped: [], events: [] });
  {
    const dir = linkedDir();
    mkdirSync(path.join(dir, "out"), { recursive: true });
    writeFileSync(path.join(dir, "out", "home.png"), PNG);
    writeFileSync(path.join(dir, "out", "shots.json"), JSON.stringify([{ node_id: "V-home", platform: "web", file: "home.png" }]));
    const http = makeMockHttpClient(uploadThenDoor());
    const out = [];
    const result = await runShot(["--manifest", "out/shots.json", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("hosted file: exits ok", result.ok === true, () => out.join("\n"));
    check(
      "hosted file: uploads the bytes (resolved against the manifest) before the door call",
      http.calls.length === 2 &&
        /\/api\/graph\/projects\/prj_test\/assets$/.test(http.calls[0].url) &&
        http.calls[0].init.method === "POST" &&
        http.calls[0].init.headers.authorization === "Bearer t" &&
        Buffer.from(http.calls[0].init.body).equals(PNG),
      () => JSON.stringify(http.calls.map((c) => c.url)),
    );
    const door = http.calls[1] ? JSON.parse(http.calls[1].init.body) : {};
    check("hosted file: the door entry carries the uploaded url", door.entries?.[0]?.url === ASSET_URL && door.entries[0].file === undefined, JSON.stringify(door));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "home.png"), PNG);
    const http = makeMockHttpClient(uploadThenDoor());
    const out = [];
    const result = await runShot(["V-home", "web", "home.png", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("hosted file: a positional local file is uploaded too", result.ok === true && http.calls.length === 2 && JSON.parse(http.calls[1].init.body).entries[0].url === ASSET_URL, () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "home.png"), PNG);
    writeFileSync(path.join(dir, "shots.json"), JSON.stringify([{ node_id: "V-home", platform: "web", file: "home.png" }]));
    const http = makeMockHttpClient(uploadThenDoor(403));
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("hosted file: a refused upload is exit 1 naming the scope, and the door is never called", result.ok === false && http.calls.length === 1 && out.some((m) => /screenshot:append/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "shots.json"), JSON.stringify([{ node_id: "V-home", platform: "web", file: "missing.png" }]));
    const http = makeMockHttpClient(uploadThenDoor());
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("hosted file: a missing file is exit 1 before any request", result.ok === false && http.calls.length === 0 && out.some((m) => /missing\.png/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "shots.json"), JSON.stringify([{ node_id: "V-home", platform: "web", file: "a.png", url: "https://x.test/a.png" }]));
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: makeMockHttpClient(uploadThenDoor()), log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("a manifest entry with both url and file is refused", result.ok === false && out.some((m) => /url or file/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }

  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
    writeFileSync(path.join(dir, "shots.json"), JSON.stringify([{ node_id: "V-home", platform: "web", file: ".env" }]));
    const http = makeMockHttpClient(uploadThenDoor());
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("hosted file: a file that is not an image is refused before any request", result.ok === false && http.calls.length === 0 && out.some((m) => /not a PNG, JPEG, WebP or GIF/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    mkdirSync(path.join(dir, "shots"), { recursive: true });
    const http = makeMockHttpClient(uploadThenDoor());
    const out = [];
    await runShot(["V-home", "web", "shots", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("hosted file: a positional directory is not an upload, it goes to the door as a value", !http.calls.some((c) => /\/assets$/.test(c.url)) && http.calls.some((c) => /\/screenshots$/.test(c.url)), () => JSON.stringify(http.calls.map((c) => c.url)));
    rmSync(dir, { recursive: true, force: true });
  }

  // --- Kommit ---------------------------------------------------------------------
  {
    const dir = mkdtempSync(path.join(tmpdir(), "arkaik-shot-kommit-"));
    mkdirSync(path.join(dir, "docs", "arkaik"), { recursive: true });
    const bundlePath = path.join(dir, "docs", "arkaik", "bundle.json");
    const journalPath = path.join(dir, "docs", "arkaik", "journal.jsonl");
    writeFileSync(bundlePath, BUNDLE);
    writeFileSync(journalPath, `${CREATED}\n`);
    writeFileSync(path.join(dir, "shots.json"), MANIFEST);
    const res = spawnSync(process.execPath, [CLI, "shot", "--manifest", "shots.json", "--commit", "abc1234", "--order", "7"], { encoding: "utf8", cwd: dir });
    check("kommit: exits 0", res.status === 0, res.stderr + res.stdout);
    const bundle = JSON.parse(readFileSync(bundlePath, "utf8"));
    const home = bundle.nodes.find((n) => n.id === "V-home");
    check("kommit: the slot is written", home.metadata?.platformScreenshots?.web === "https://shots.example/home.png", JSON.stringify(home.metadata));
    check("kommit: the meta carries ci provenance", home.metadata?.platformScreenshotMeta?.web?.source === "ci" && home.metadata.platformScreenshotMeta.web.order === 7 && home.metadata.platformScreenshotMeta.web.ci_order === 7, JSON.stringify(home.metadata));
    const lines = readFileSync(journalPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    check("kommit: one screenshot.recorded appended with actor arkaik-cli", lines.find((e) => e.type === "screenshot.recorded" && e.actor === "arkaik-cli" && e.url === "https://shots.example/home.png" && e.order === 7) !== undefined, JSON.stringify(lines));
    const validate = spawnSync(process.execPath, [CLI, "validate", bundlePath], { encoding: "utf8", cwd: dir });
    check("kommit: the bundle validates after the write", validate.status === 0, validate.stdout + validate.stderr);
    const again = spawnSync(process.execPath, [CLI, "shot", "--manifest", "shots.json", "--commit", "abc1234", "--order", "7"], { encoding: "utf8", cwd: dir });
    check("kommit: a re-run writes nothing and exits 0", again.status === 0 && readFileSync(journalPath, "utf8").trim().split("\n").length === 2, again.stdout + again.stderr);
    const manual = spawnSync(process.execPath, [CLI, "shot", "V-home", "web", "https://shots.example/by-hand.png"], { encoding: "utf8", cwd: dir });
    check("kommit: a positional shot without --commit is manual", manual.status === 0 && JSON.parse(readFileSync(bundlePath, "utf8")).nodes[0].metadata.platformScreenshotMeta.web.source === "manual", manual.stdout + manual.stderr);
    const before = readFileSync(bundlePath, "utf8");
    const http = spawnSync(process.execPath, [CLI, "shot", "V-home", "web", "http://x/a.png"], { encoding: "utf8", cwd: dir });
    check("kommit: an http:// value is refused up front and the bundle is untouched", http.status === 1 && /https:\/\//.test(http.stderr) && readFileSync(bundlePath, "utf8") === before, http.stdout + http.stderr);
    writeFileSync(path.join(dir, "file-shots.json"), JSON.stringify([{ node_id: "V-home", platform: "web", file: "home.png" }]));
    const fileShot = spawnSync(process.execPath, [CLI, "shot", "--manifest", "file-shots.json"], { encoding: "utf8", cwd: dir });
    check("kommit: a manifest file entry is refused (uploads are hosted only) and the bundle is untouched", fileShot.status === 1 && /hosted/.test(fileShot.stderr) && readFileSync(bundlePath, "utf8") === before, fileShot.stdout + fileShot.stderr);
    rmSync(dir, { recursive: true, force: true });
  }

  // --- web screen formats (docs/superpowers/specs/2026-12-20-web-screen-formats-design.md) ---
  const FORMATS_MANIFEST = JSON.stringify([
    { node_id: "V-home", platform: "web", format: "mobile", url: "https://shots.example/home-m.png" },
    { node_id: "V-home", platform: "web", format: "desktop", url: "https://shots.example/home-d.png" },
    { node_id: "V-home", platform: "web", url: "https://shots.example/home.png" },
  ]);
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "shots.json"), FORMATS_MANIFEST);
    const http = makeMockHttpClient(() => jsonResponse(200, {
      version: "2",
      applied: [
        { node_id: "V-home", platform: "web", format: "mobile", url: "https://shots.example/home-m.png" },
        { node_id: "V-home", platform: "web", format: "desktop", url: "https://shots.example/home-d.png" },
        { node_id: "V-home", platform: "web", url: "https://shots.example/home.png" },
      ],
      skipped: [],
      events: [],
    }));
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    const body = http.calls[0] ? JSON.parse(http.calls[0].init.body) : { entries: [] };
    check("formats hosted: a manifest format reaches the request body, and an entry without one carries no key", result.ok === true && body.entries[0].format === "mobile" && body.entries[1].format === "desktop" && !("format" in body.entries[2]), JSON.stringify(body));
    check("formats hosted: the output names each slot", out.some((m) => /recorded: V-home@web:mobile ←/.test(m)) && out.some((m) => /recorded: V-home@web:desktop ←/.test(m)) && out.some((m) => /recorded: V-home@web ←/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    const http = makeMockHttpClient(() => jsonResponse(200, { version: "2", applied: [], skipped: [{ index: 0, node_id: "V-home", platform: "web", format: "mobile", reason: "unchanged" }], events: [] }));
    const out = [];
    const result = await runShot(["V-home", "web", "https://shots.example/home-m.png", "--format", "mobile", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    const body = http.calls[0] ? JSON.parse(http.calls[0].init.body) : { entries: [] };
    check("formats hosted: the positional --format reaches the request body", result.ok === true && body.entries[0].format === "mobile" && body.entries[0].platform === "web", JSON.stringify(body));
    check("formats hosted: a skip names the slot", out.some((m) => /skipped: V-home@web:mobile — unchanged/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    const http = makeMockHttpClient(() => jsonResponse(422, { error: "refused", refusals: [{ index: 0, node_id: "V-home", platform: "ios", format: "mobile", reason: "format_not_applicable", detail: "ios has no screen formats; only web does" }] }));
    const out = [];
    const result = await runShot(["V-home", "ios", "https://shots.example/a.png", "--format", "mobile", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("formats hosted: a format_not_applicable refusal is exit 1 naming the slot", result.ok === false && out.some((m) => /V-home@ios:mobile.*format_not_applicable/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    const http = makeMockHttpClient(() => jsonResponse(200, {}));
    const out = [];
    const result = await runShot(["V-home", "web", "https://shots.example/a.png", "--format", "tablet", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("formats: an unknown --format fails before any request, naming the formats", result.ok === false && http.calls.length === 0 && out.some((m) => /"tablet"/.test(m) && /mobile, desktop/.test(m)), () => out.join("\n"));
    writeFileSync(path.join(dir, "bad.json"), JSON.stringify([{ node_id: "V-home", platform: "web", format: "tablet", url: "https://shots.example/a.png" }]));
    const out2 = [];
    const result2 = await runShot(["--manifest", "bad.json", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out2.push(m), errorLog: (m) => out2.push(m) });
    check("formats: an unknown manifest format fails before any request", result2.ok === false && http.calls.length === 0 && out2.some((m) => /bad\.json\[0\]\.format/.test(m) && /mobile, desktop/.test(m)), () => out2.join("\n"));
    const out4 = [];
    const result4 = await runShot(["V-home", "web", "https://shots.example/a.png", "--commit", "abc1234", "--order", "5", "--format"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out4.push(m), errorLog: (m) => out4.push(m) });
    check("formats: a trailing --format with no value is refused, not recorded as the plain slot", result4.ok === false && http.calls.length === 0 && out4.some((m) => /--format needs a value/.test(m)), () => out4.join("\n"));
    const out3 = [];
    const result3 = await runShot(["--manifest", "shots.json", "--format", "mobile", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out3.push(m), errorLog: (m) => out3.push(m) });
    check("formats: --format without a positional shot is refused, not silently ignored", result3.ok === false && http.calls.length === 0 && out3.some((m) => /--format/.test(m) && /positional/.test(m)), () => out3.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "shots.json"), FORMATS_MANIFEST);
    const http = makeMockHttpClient(() => jsonResponse(200, {}));
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "5", "--dry-run"], { cwd: dir, env: {}, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("formats: a dry run names each slot and sends nothing", result.ok === true && http.calls.length === 0 && out.some((m) => /V-home@web:mobile ←/.test(m)) && out.some((m) => /V-home@web:desktop ←/.test(m)) && out.some((m) => /V-home@web ←/.test(m)), () => out.join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = linkedDir();
    writeFileSync(path.join(dir, "home.png"), PNG);
    writeFileSync(path.join(dir, "shots.json"), JSON.stringify([
      { node_id: "V-home", platform: "web", file: "home.png" },
      { node_id: "V-home", platform: "ios", format: "mobile", file: "home.png" },
    ]));
    const http = makeMockHttpClient(uploadThenDoor());
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    check("formats hosted file: a format on a native platform is refused before any upload, naming the slot", result.ok === false && http.calls.length === 0 && out.some((m) => /refused: V-home@ios:mobile — format_not_applicable/.test(m)), () => `${out.join("\n")} ${JSON.stringify(http.calls.map((c) => c.url))}`);
    rmSync(dir, { recursive: true, force: true });
  }
  {
    // The mock numbers its uploads, so this proves the CLI records each format's own uploaded url, not that the server is content-addressed (the assets route tests cover that).
    const PNG_M = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 1, 1]);
    const PNG_D = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 2, 2]);
    const dir = linkedDir();
    writeFileSync(path.join(dir, "m.png"), PNG_M);
    writeFileSync(path.join(dir, "d.png"), PNG_D);
    writeFileSync(path.join(dir, "shots.json"), JSON.stringify([
      { node_id: "V-home", platform: "web", format: "mobile", file: "m.png" },
      { node_id: "V-home", platform: "web", format: "desktop", file: "d.png" },
    ]));
    let uploads = 0;
    const http = makeMockHttpClient((url) => {
      if (/\/assets$/.test(url)) {
        uploads++;
        return jsonResponse(201, { id: `${String(uploads).repeat(64)}.png`, url: `https://arkaik.test/api/graph/projects/prj_test/assets/${String(uploads).repeat(64)}.png`, bytes: 14, content_type: "image/png" });
      }
      return jsonResponse(200, { version: "2", applied: [], skipped: [], events: [] });
    });
    const out = [];
    const result = await runShot(["--manifest", "shots.json", "--commit", "abc1234", "--order", "5"], { cwd: dir, env: { ARKAIK_TOKEN: "t" }, httpClient: http, log: (m) => out.push(m), errorLog: (m) => out.push(m) });
    const door = http.calls.find((c) => /\/screenshots$/.test(c.url));
    const entries = door ? JSON.parse(door.init.body).entries : [];
    check("formats hosted file: each format uploads its own image and records its own url", result.ok === true && uploads === 2 && entries[0].format === "mobile" && entries[1].format === "desktop" && entries[0].url !== entries[1].url, () => `${out.join("\n")} ${JSON.stringify(entries)}`);
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = mkdtempSync(path.join(tmpdir(), "arkaik-shot-kommit-fmt-"));
    mkdirSync(path.join(dir, "docs", "arkaik"), { recursive: true });
    const bundlePath = path.join(dir, "docs", "arkaik", "bundle.json");
    const journalPath = path.join(dir, "docs", "arkaik", "journal.jsonl");
    writeFileSync(bundlePath, BUNDLE);
    writeFileSync(journalPath, `${CREATED}\n`);
    writeFileSync(path.join(dir, "shots.json"), FORMATS_MANIFEST);
    const res = spawnSync(process.execPath, [CLI, "shot", "--manifest", "shots.json", "--commit", "abc1234", "--order", "7"], { encoding: "utf8", cwd: dir });
    check("formats kommit: exits 0", res.status === 0, res.stderr + res.stdout);
    const home = JSON.parse(readFileSync(bundlePath, "utf8")).nodes.find((n) => n.id === "V-home");
    check("formats kommit: each format lands in its own map, the plain slot in platformScreenshots", home.metadata?.webFormatScreenshots?.mobile === "https://shots.example/home-m.png" && home.metadata.webFormatScreenshots.desktop === "https://shots.example/home-d.png" && home.metadata.platformScreenshots?.web === "https://shots.example/home.png", JSON.stringify(home.metadata));
    check("formats kommit: the meta carries ci provenance per format", home.metadata?.webFormatScreenshotMeta?.mobile?.ci_order === 7 && home.metadata.webFormatScreenshotMeta.desktop?.ci_order === 7, JSON.stringify(home.metadata));
    const lines = readFileSync(journalPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const recorded = lines.filter((e) => e.type === "screenshot.recorded");
    check("formats kommit: the journal holds the format on its events, and none on the plain one", recorded.find((e) => e.format === "mobile" && e.url === "https://shots.example/home-m.png") !== undefined && recorded.find((e) => e.format === "desktop") !== undefined && recorded.find((e) => e.url === "https://shots.example/home.png" && !("format" in e)) !== undefined, JSON.stringify(recorded));
    check("formats kommit: the printed lines tell mobile from desktop", /screenshot recorded \[web:mobile\]/.test(res.stdout) && /screenshot recorded \[web:desktop\]/.test(res.stdout) && /screenshot recorded \[web\] ->/.test(res.stdout), res.stdout);
    const validate = spawnSync(process.execPath, [CLI, "validate", bundlePath], { encoding: "utf8", cwd: dir });
    check("formats kommit: the bundle validates after the write", validate.status === 0, validate.stdout + validate.stderr);
    const again = spawnSync(process.execPath, [CLI, "shot", "--manifest", "shots.json", "--commit", "abc1234", "--order", "7"], { encoding: "utf8", cwd: dir });
    check("formats kommit: a re-run writes nothing", again.status === 0 && readFileSync(journalPath, "utf8").trim().split("\n").length === lines.length, again.stdout + again.stderr);
    const before = readFileSync(bundlePath, "utf8");
    const ios = spawnSync(process.execPath, [CLI, "shot", "V-home", "ios", "https://shots.example/i.png", "--format", "mobile"], { encoding: "utf8", cwd: dir });
    check("formats kommit: a format on a platform other than web is refused and the bundle is untouched", ios.status === 1 && /format_not_applicable|no screen formats/.test(ios.stderr) && readFileSync(bundlePath, "utf8") === before, ios.stdout + ios.stderr);
    const positional = spawnSync(process.execPath, [CLI, "shot", "V-home", "web", "https://shots.example/home-m2.png", "--format", "mobile"], { encoding: "utf8", cwd: dir });
    const lines2 = readFileSync(journalPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    check("formats kommit: a positional --format records a manual shot for that format", positional.status === 0 && lines2.some((e) => e.type === "screenshot.recorded" && e.format === "mobile" && e.source === "manual" && e.url === "https://shots.example/home-m2.png"), positional.stdout + positional.stderr);
    rmSync(dir, { recursive: true, force: true });
  }

  // --- argv errors ------------------------------------------------------------------
  {
    const res = spawnSync(process.execPath, [CLI, "shot", "--manifest=shots.json"], { encoding: "utf8" });
    check("an --flag=value form is refused", res.status === 1 && /Unknown flag/.test(res.stderr), res.stderr);
    const help = spawnSync(process.execPath, [CLI, "shot", "--help"], { encoding: "utf8" });
    check("--help prints usage and exits 0", help.status === 0 && /arkaik shot/.test(help.stdout));
  }

  rmSync(TEST_BUILD_DIR, { recursive: true, force: true });
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
