#!/usr/bin/env node

/**
 * JSON-RPC harness for the arkaik-mcp server (docs/spec/mcp.md § Testing) —
 * the CLI harness pattern over stdio: spawn the built server against a
 * tmpdir copy of the fixture bundle + journal sidecar, speak MCP
 * (initialize, tools/list, tools/call), and assert read-tool shapes, the
 * write round-trip (journal appended, snapshot canonical, validator clean),
 * and the gate (a refused mutation leaves the files byte-identical).
 *
 * Run via `npm run test:mcp` (builds `arkaik` for dist/io.js, then
 * `arkaik-mcp`, then this).
 */

const { spawn } = require("child_process");
const { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } = require("fs");
const { tmpdir } = require("os");
const path = require("path");
const readline = require("readline");

const ROOT = path.join(__dirname, "..", "..");
const SERVER = path.join(ROOT, "packages", "mcp", "dist", "index.js");
const FIXTURES = path.join(__dirname, "fixtures");

if (!existsSync(SERVER)) {
  console.error("arkaik-mcp is not built. Run: npm run build -w arkaik-mcp (test:mcp does this).");
  process.exit(1);
}

let failures = 0;
function check(name, cond, detail = "") {
  if (cond) console.log(`PASS: ${name}`);
  else {
    failures++;
    console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/** Spawn a server over a fresh tmpdir fixture; returns an rpc client. */
function startSession() {
  const dir = mkdtempSync(path.join(tmpdir(), "arkaik-mcp-"));
  const bundlePath = path.join(dir, "bundle.json");
  copyFileSync(path.join(FIXTURES, "bundle.json"), bundlePath);
  copyFileSync(path.join(FIXTURES, "journal.jsonl"), path.join(dir, "journal.jsonl"));

  const child = spawn(process.execPath, [SERVER, "--bundle", bundlePath], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;

  lines.on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      waiter(message);
    }
  });

  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for ${method} (id ${id})`));
      }, 15000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  const notify = (method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  };

  const callTool = async (name, args = {}) => {
    const response = await request("tools/call", { name, arguments: args });
    if (response.error) return { rpcError: response.error };
    const text = response.result.content?.[0]?.text ?? "";
    return { isError: Boolean(response.result.isError), body: text ? JSON.parse(text) : undefined };
  };

  const close = () => {
    child.stdin.end();
    rmSync(dir, { recursive: true, force: true });
  };

  return { dir, bundlePath, journalPath: path.join(dir, "journal.jsonl"), request, notify, callTool, close, child };
}

const journalLineCount = (journalPath) =>
  readFileSync(journalPath, "utf8").split("\n").filter(Boolean).length;

async function main() {
  const session = startSession();
  const { bundlePath, journalPath, request, notify, callTool } = session;

  // --- Handshake -------------------------------------------------------------
  const init = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "harness", version: "0" },
  });
  check(
    "initialize negotiates",
    init.result?.protocolVersion === "2025-06-18" && init.result?.serverInfo?.name === "arkaik-mcp",
    JSON.stringify(init).slice(0, 200),
  );
  notify("notifications/initialized");

  const listed = await request("tools/list");
  const toolNames = (listed.result?.tools ?? []).map((tool) => tool.name);
  // 16 graph tools + 14 kritik_* + 3 weighing + 2 qualification + 2 decision (docs/spec/mcp.md § Tool Catalog).
  check("tools/list exposes the 38-tool catalog", toolNames.length === 38, toolNames.join(", "));
  for (const name of ["list_nodes", "get_node", "create_node", "update_node", "add_edge", "validate_bundle", "get_map", "upload_screenshot", "record_screenshot", "remove_screenshot"]) {
    check(`catalog includes ${name}`, toolNames.includes(name));
  }
  for (const name of ["kritik_matrix", "kritik_score", "kritik_open_finding", "kritik_resolve_finding"]) {
    check(`catalog includes ${name}`, toolNames.includes(name));
  }
  for (const name of ["get_matrix", "assess", "save_positioning"]) {
    check(`catalog includes ${name}`, toolNames.includes(name));
  }
  for (const name of ["qualify_signal", "promote_signal", "decide_option", "stake_proof"]) {
    check(`catalog includes ${name}`, toolNames.includes(name));
  }
  const createDef = (listed.result?.tools ?? []).find((tool) => tool.name === "create_node");
  check(
    "tool schemas carry format enums",
    JSON.stringify(createDef?.inputSchema ?? {}).includes('"api-endpoint"'),
  );

  const unknown = await request("tools/call", { name: "no_such_tool", arguments: {} });
  check("unknown tool is a JSON-RPC error", unknown.error?.code === -32602, JSON.stringify(unknown.error));

  // --- Read tools -------------------------------------------------------------
  const listNodes = await callTool("list_nodes", { species: "view" });
  check(
    "list_nodes filters by species",
    listNodes.body?.total === 2 && listNodes.body.nodes.every((node) => node.species === "view"),
    JSON.stringify(listNodes.body).slice(0, 160),
  );

  const query = await callTool("list_nodes", { query: "profile" });
  check(
    "list_nodes query matches title/description",
    query.body?.total === 3,
    `expected V-profile + API-get-profile + DM-profile, got ${JSON.stringify(query.body?.nodes.map((n) => n.id))}`,
  );

  const getNode = await callTool("get_node", { node_id: "V-profile" });
  check(
    "get_node returns edges with neighbor titles",
    getNode.body?.edges.length === 3 &&
      getNode.body.edges.some((edge) => edge.other.title === "Get profile" && edge.direction === "out"),
    JSON.stringify(getNode.body?.edges),
  );
  check(
    "get_node where-used covers composes + playlist",
    getNode.body?.whereUsedFlows.length === 1 && getNode.body.whereUsedFlows[0].id === "F-onboard",
  );
  check(
    "get_node timeline comes from the journal",
    getNode.body?.timeline.length === 1 && getNode.body.timeline[0].type === "node.created",
  );
  const ghost = await callTool("get_node", { node_id: "V-ghost" });
  check("get_node unknown id is an isError result", ghost.isError === true && /V-ghost/.test(ghost.body.message));

  const changelog = await callTool("get_changelog", {});
  check(
    "get_changelog lists releases newest-first with counts",
    changelog.body?.releases.length === 1 &&
      changelog.body.releases[0].version === "0.1.0" &&
      changelog.body.releases[0].eventCount === 5,
    JSON.stringify(changelog.body),
  );
  const slice = await callTool("get_changelog", { version: "0.1.0" });
  check("get_changelog slices one version", slice.body?.toVersion === "0.1.0" && slice.body.events.length === 5);

  const backlog = await callTool("get_backlog", {});
  check(
    "get_backlog returns open items",
    backlog.body?.items.length === 1 && backlog.body.ideas[0].title === "Avatar upload",
  );

  const maps = await callTool("list_maps", {});
  check(
    "list_maps returns built-ins + stored definitions with counts",
    maps.body?.maps.length === 5 &&
      maps.body.maps.some((entry) => entry.definition.id === "onboarding") &&
      maps.body.maps.some((entry) => entry.definition.id === "screens"),
    JSON.stringify(maps.body?.maps.map((entry) => [entry.definition.id, entry.nodeCount])),
  );
  const systemMap = await callTool("get_map", { map_id: "system" });
  check(
    "get_map computes the subgraph",
    systemMap.body?.nodes.length === 4 && systemMap.body.edges.length === 2,
    `system map: ${systemMap.body?.nodes.length} nodes / ${systemMap.body?.edges.length} edges (2 views + api + dm; both cross-layer edges)`,
  );

  // The Screens map's subgraph is every flow and view, and no edge: the wall
  // model that draws strips is app-side, `get_map` serves the kind's selection.
  const screensMap = await callTool("get_map", { map_id: "screens" });
  check(
    "get_map screens returns the flows and views and no edge",
    JSON.stringify((screensMap.body?.nodes ?? []).map((node) => node.id).sort()) ===
      JSON.stringify(["F-onboard", "V-profile", "V-welcome"]) && screensMap.body?.edges?.length === 0,
    `screens map: ${JSON.stringify((screensMap.body?.nodes ?? []).map((node) => node.id))} / ${screensMap.body?.edges?.length} edges`,
  );

  // Audience symmetry (issue #319): a product-scoped map answers the same
  // question here as it does on the canvas. `admin-system` is the built-in
  // System map plus `product: "admin"`, and only V-profile stores that
  // membership — V-welcome is unassigned and drops out, while the API and data
  // model V-profile reaches derive their way in.
  const adminMap = await callTool("get_map", { map_id: "admin-system" });
  check(
    "get_map applies MapDefinition.product",
    JSON.stringify((adminMap.body?.nodes ?? []).map((node) => node.id).sort()) ===
      JSON.stringify(["API-get-profile", "DM-profile", "V-profile"]),
    `admin-system: ${JSON.stringify((adminMap.body?.nodes ?? []).map((node) => node.id))}`,
  );
  const adminEntry = (maps.body?.maps ?? []).find((entry) => entry.definition.id === "admin-system");
  check(
    "list_maps counts a product-scoped map through its restriction",
    adminEntry?.nodeCount === 3 && adminEntry?.edgeCount === 2,
    `admin-system counts: ${adminEntry?.nodeCount} nodes / ${adminEntry?.edgeCount} edges`,
  );

  const validation = await callTool("validate_bundle", {});
  check("validate_bundle reports the fixture clean", validation.body?.valid === true, JSON.stringify(validation.body));

  // --- Write round-trip -------------------------------------------------------
  const linesBefore = journalLineCount(journalPath);
  const updated = await callTool("update_node", { node_id: "V-profile", patch: { status: "live" } });
  check(
    "update_node emits node.status_changed with the mcp actor",
    updated.isError !== true &&
      updated.body.events.some((event) => event.type === "node.status_changed" && event.actor === "arkaik-mcp"),
    JSON.stringify(updated.body).slice(0, 240),
  );
  check("update appends to the journal sidecar", journalLineCount(journalPath) > linesBefore);
  const snapshotAfterUpdate = JSON.parse(readFileSync(bundlePath, "utf8"));
  check(
    "snapshot rewrite reflects the patch and stays sidecar-shaped",
    snapshotAfterUpdate.nodes.find((node) => node.id === "V-profile").status === "live" &&
      snapshotAfterUpdate.journal === undefined,
  );
  const revalidated = await callTool("validate_bundle", {});
  check("bundle validates clean after the write", revalidated.body?.valid === true, JSON.stringify(revalidated.body));

  const noop = await callTool("update_node", { node_id: "V-profile", patch: { status: "live" } });
  const linesAfterNoop = journalLineCount(journalPath);
  check(
    "no-op patch writes nothing",
    noop.body?.events.length === 0 && linesAfterNoop === linesBefore + 1,
    JSON.stringify(noop.body),
  );

  // --- record_screenshot / remove_screenshot (screenshot events, part 2) ------
  const recorded = await callTool("record_screenshot", { node_id: "V-profile", platform: "web", form: "url", value: "https://shots.example/profile.png", detail: "from the fixture" });
  check(
    "record_screenshot emits screenshot.recorded with the mcp actor and source manual",
    recorded.body?.events?.some((e) => e.type === "screenshot.recorded" && e.actor === "arkaik-mcp" && e.source === "manual" && e.url === "https://shots.example/profile.png"),
    JSON.stringify(recorded.body),
  );
  check("record_screenshot returns the slot", recorded.body?.node?.metadata?.platformScreenshots?.web === "https://shots.example/profile.png", JSON.stringify(recorded.body?.node?.metadata));
  const recordedAgain = await callTool("record_screenshot", { node_id: "V-profile", platform: "web", form: "url", value: "https://shots.example/profile.png" });
  check("the same value again is a no-op", recordedAgain.body?.events?.length === 0 && /no-op/i.test(recordedAgain.body?.note ?? ""), JSON.stringify(recordedAgain.body));
  const badPlatform = await callTool("record_screenshot", { node_id: "V-profile", platform: "ios", form: "url", value: "https://shots.example/p.png" });
  check("a platform the node does not list is a tool error naming platform_not_applicable", badPlatform.isError === true && /platform_not_applicable/.test(badPlatform.body?.message ?? ""), JSON.stringify(badPlatform.body));
  const cleared = await callTool("remove_screenshot", { node_id: "V-profile", platform: "web" });
  check("remove_screenshot emits screenshot.removed", cleared.body?.events?.some((e) => e.type === "screenshot.removed"), JSON.stringify(cleared.body));

  // --- format on both screenshot tools (web screen formats) -------------------
  for (const name of ["record_screenshot", "remove_screenshot"]) {
    const def = (listed.result?.tools ?? []).find((tool) => tool.name === name);
    check(
      `${name}: the format argument is an enum of the screen formats, and optional`,
      JSON.stringify(def?.inputSchema?.properties?.format?.enum) === JSON.stringify(["mobile", "desktop"]) && !(def?.inputSchema?.required ?? []).includes("format"),
      JSON.stringify(def?.inputSchema),
    );
  }
  const fmtDesktop = await callTool("record_screenshot", { node_id: "V-profile", platform: "web", format: "desktop", form: "url", value: "https://shots.example/profile-desktop.png" });
  check(
    "record_screenshot with a format emits screenshot.recorded carrying it",
    fmtDesktop.body?.events?.some((e) => e.type === "screenshot.recorded" && e.platform === "web" && e.format === "desktop" && e.url === "https://shots.example/profile-desktop.png"),
    JSON.stringify(fmtDesktop.body),
  );
  const fmtMd = fmtDesktop.body?.node?.metadata;
  check(
    "record_screenshot with a format fills the format map, not the platform's",
    fmtMd?.webFormatScreenshots?.desktop === "https://shots.example/profile-desktop.png" && fmtMd?.platformScreenshots?.web === undefined,
    JSON.stringify(fmtMd),
  );
  const fmtMobile = await callTool("record_screenshot", { node_id: "V-profile", platform: "web", format: "mobile", form: "url", value: "https://shots.example/profile-mobile.png" });
  check(
    "mobile and desktop of one view coexist",
    fmtMobile.body?.node?.metadata?.webFormatScreenshots?.mobile === "https://shots.example/profile-mobile.png" && fmtMobile.body?.node?.metadata?.webFormatScreenshots?.desktop === "https://shots.example/profile-desktop.png",
    JSON.stringify(fmtMobile.body?.node?.metadata),
  );
  const fmtAgain = await callTool("record_screenshot", { node_id: "V-profile", platform: "web", format: "desktop", form: "url", value: "https://shots.example/profile-desktop.png" });
  check("the same format value again is a no-op", fmtAgain.body?.events?.length === 0 && /no-op/i.test(fmtAgain.body?.note ?? ""), JSON.stringify(fmtAgain.body));
  const fmtIos = await callTool("record_screenshot", { node_id: "V-profile", platform: "ios", format: "mobile", form: "url", value: "https://shots.example/p.png" });
  check("a format on a platform other than web is a tool error naming format_not_applicable", fmtIos.isError === true && /format_not_applicable/.test(fmtIos.body?.message ?? ""), JSON.stringify(fmtIos.body));
  const fmtTablet = await callTool("record_screenshot", { node_id: "V-profile", platform: "web", format: "tablet", form: "url", value: "https://shots.example/p.png" });
  check("an unknown format is a tool error naming the formats", fmtTablet.isError === true && /mobile, desktop/.test(fmtTablet.body?.message ?? ""), JSON.stringify(fmtTablet.body));
  const fmtRemoved = await callTool("remove_screenshot", { node_id: "V-profile", platform: "web", format: "desktop" });
  check(
    "remove_screenshot with a format clears that format only",
    fmtRemoved.body?.events?.some((e) => e.type === "screenshot.removed" && e.platform === "web" && e.format === "desktop") &&
      fmtRemoved.body?.node?.metadata?.webFormatScreenshots?.desktop === undefined &&
      fmtRemoved.body?.node?.metadata?.webFormatScreenshots?.mobile === "https://shots.example/profile-mobile.png",
    JSON.stringify(fmtRemoved.body),
  );
  const fmtRemovedAgain = await callTool("remove_screenshot", { node_id: "V-profile", platform: "web", format: "desktop" });
  check("removing an empty format slot is a no-op", fmtRemovedAgain.body?.events?.length === 0 && /no-op/i.test(fmtRemovedAgain.body?.note ?? ""), JSON.stringify(fmtRemovedAgain.body));
  const fmtRemoveBad = await callTool("remove_screenshot", { node_id: "V-profile", platform: "web", format: "tablet" });
  check("remove_screenshot with an unknown format is a tool error", fmtRemoveBad.isError === true && /mobile, desktop/.test(fmtRemoveBad.body?.message ?? ""), JSON.stringify(fmtRemoveBad.body));
  await callTool("remove_screenshot", { node_id: "V-profile", platform: "web", format: "mobile" });

  const created = await callTool("create_node", {
    species: "view",
    title: "Profile page",
    platforms: ["web"],
  });
  check(
    "create_node disambiguates the derived id",
    created.isError !== true && created.body.node.id === "V-profile-page",
    JSON.stringify(created.body?.node),
  );

  const edged = await callTool("add_edge", {
    source_id: "F-onboard",
    target_id: created.body.node.id,
    edge_type: "composes",
  });
  check("add_edge persists and emits edge.added", edged.isError !== true && edged.body.events[0].type === "edge.added");

  const removed = await callTool("remove_edge", { edge_id: edged.body.edge.id });
  check("remove_edge round-trips", removed.isError !== true && removed.body.events[0].type === "edge.removed");

  // Issue #264: a first-party api-endpoint may `calls` another api-endpoint
  // (a server action / BFF route fanning out to internal/external APIs). The
  // write-gate delegates to validateBundle, which now admits this pair.
  const fanoutApi = await callTool("create_node", {
    species: "api-endpoint",
    title: "Enrich preview",
    platforms: ["web"],
  });
  const fanoutEdge = await callTool("add_edge", {
    source_id: fanoutApi.body.node.id,
    target_id: "API-get-profile",
    edge_type: "calls",
  });
  check(
    "add_edge accepts api-endpoint -> api-endpoint calls (issue #264)",
    fanoutEdge.isError !== true && fanoutEdge.body.events[0].type === "edge.added",
    JSON.stringify(fanoutEdge.body).slice(0, 240),
  );
  // Clean up so the api fan-out node/edge leave no residue for later checks.
  await callTool("delete_node", { node_id: fanoutApi.body.node.id });

  const deleted = await callTool("delete_node", { node_id: created.body.node.id });
  check(
    "delete_node cascades and emits node.deleted only",
    deleted.isError !== true &&
      deleted.body.events.length === 1 &&
      deleted.body.events[0].type === "node.deleted",
    JSON.stringify(deleted.body),
  );

  const idea = await callTool("propose_idea", { title: "Dark mode" });
  const snapshotBytesAfterIdea = readFileSync(bundlePath, "utf8");
  check(
    "propose_idea is journal-only",
    idea.isError !== true &&
      idea.body.events[0].type === "idea.proposed" &&
      JSON.stringify(JSON.parse(snapshotBytesAfterIdea).nodes.map((n) => n.id)) ===
        JSON.stringify(snapshotAfterUpdate.nodes.map((n) => n.id)),
  );
  const backlogAfter = await callTool("get_backlog", {});
  check("the new idea shows in the backlog", backlogAfter.body?.items.some((item) => item.title === "Dark mode"));

  // --- Playlist composition: a populated flow in one call (issue #263) ---------
  const flowCreate = await callTool("create_node", {
    species: "flow",
    title: "Reader discovery",
    platforms: ["web"],
    metadata: {
      playlist: {
        entries: [
          { type: "view", view_id: "V-welcome" },
          { type: "view", view_id: "V-profile" },
        ],
      },
    },
  });
  check(
    "create_node builds a populated flow in a single call",
    flowCreate.isError !== true && flowCreate.body.node.id === "F-reader-discovery",
    JSON.stringify(flowCreate.body).slice(0, 240),
  );
  check(
    "create_node synthesizes a composes edge per playlist ref",
    Array.isArray(flowCreate.body?.edges) &&
      flowCreate.body.edges.length === 2 &&
      flowCreate.body.edges.every(
        (edge) => edge.edge_type === "composes" && edge.source_id === "F-reader-discovery",
      ),
    JSON.stringify(flowCreate.body?.edges),
  );
  check(
    "the synthesized edges emit edge.added alongside node.created",
    flowCreate.body?.events.filter((event) => event.type === "edge.added").length === 2 &&
      flowCreate.body.events.some((event) => event.type === "node.created"),
    JSON.stringify(flowCreate.body?.events?.map((event) => event.type)),
  );
  const afterFlowCreate = await callTool("validate_bundle", {});
  check(
    "bundle validates clean after the synthesized flow",
    afterFlowCreate.body?.valid === true,
    JSON.stringify(afterFlowCreate.body),
  );
  const snapshotAfterFlow = JSON.parse(readFileSync(bundlePath, "utf8"));
  check(
    "synthesized composes edges land in the snapshot",
    ["e-F-reader-discovery-V-welcome", "e-F-reader-discovery-V-profile"].every((id) =>
      snapshotAfterFlow.edges.some((edge) => edge.id === id),
    ),
  );

  // update_node extends the playlist; only the newly referenced ref's edge is synthesized.
  const flowExtend = await callTool("update_node", {
    node_id: "F-reader-discovery",
    patch: {
      metadata: {
        playlist: {
          entries: [
            { type: "view", view_id: "V-welcome" },
            { type: "view", view_id: "V-profile" },
            { type: "flow", flow_id: "F-onboard" },
          ],
        },
      },
    },
  });
  check(
    "update_node synthesizes the composes edge for a playlist addition only",
    flowExtend.isError !== true &&
      Array.isArray(flowExtend.body?.edges) &&
      flowExtend.body.edges.length === 1 &&
      flowExtend.body.edges[0].id === "e-F-reader-discovery-F-onboard",
    JSON.stringify(flowExtend.body?.edges),
  );
  const afterFlowExtend = await callTool("validate_bundle", {});
  check(
    "bundle validates clean after the playlist extension",
    afterFlowExtend.body?.valid === true,
    JSON.stringify(afterFlowExtend.body),
  );
  const flowNoop = await callTool("update_node", {
    node_id: "F-reader-discovery",
    patch: { status: "development" },
  });
  check(
    "a non-playlist patch synthesizes no edges",
    flowNoop.isError !== true && Array.isArray(flowNoop.body?.edges) && flowNoop.body.edges.length === 0,
    JSON.stringify(flowNoop.body?.edges),
  );

  // --- The gate ----------------------------------------------------------------
  const bundleBytes = readFileSync(bundlePath, "utf8");
  const journalBytes = readFileSync(journalPath, "utf8");
  const dangling = await callTool("add_edge", { source_id: "V-profile", target_id: "V-ghost", edge_type: "calls" });
  check(
    "dangling edge is refused with pathed findings",
    dangling.isError === true && dangling.body.findings.some((finding) => finding.rule === "dangling-edge"),
    JSON.stringify(dangling.body).slice(0, 240),
  );
  check(
    "refused mutation leaves both files byte-identical",
    readFileSync(bundlePath, "utf8") === bundleBytes && readFileSync(journalPath, "utf8") === journalBytes,
  );

  const badPatch = await callTool("update_node", { node_id: "V-profile", patch: { species: "flow" } });
  check("identity fields cannot be patched", badPatch.isError === true && /species/.test(badPatch.body.message));

  // --- Acceptance layer (spec Foundation) ------------------------------------
  const createdAcc = await callTool("create_node", {
    species: "acceptance",
    title: "Profile shows avatar",
    status: "backlog",
    platforms: ["web", "ios"],
    metadata: {
      gherkin: "When I open my Profile, Then I see my avatar.",
      values: ["design-aesthetics"],
      platformStatuses: { web: "live" },
    },
  });
  check(
    "create_node accepts an acceptance (AC- id derived)",
    !createdAcc.isError && createdAcc.body?.node?.id === "AC-profile-shows-avatar",
    JSON.stringify(createdAcc.body).slice(0, 200),
  );

  const coversEdge = await callTool("add_edge", {
    source_id: "AC-profile-shows-avatar",
    target_id: "V-profile",
    edge_type: "covers",
  });
  check("add_edge accepts covers acceptance→view", !coversEdge.isError, JSON.stringify(coversEdge.body).slice(0, 200));

  const accList = await callTool("list_nodes", { species: "acceptance" });
  const accSummary = accList.body?.nodes?.find((n) => n.id === "AC-profile-shows-avatar");
  check(
    "acceptance summaries carry platform_statuses + values",
    accSummary?.platform_statuses?.web === "live" &&
      accSummary?.platform_statuses?.ios === "backlog" &&
      accSummary?.values?.[0] === "design-aesthetics",
    JSON.stringify(accSummary),
  );

  const gapList = await callTool("list_nodes", { parity_gap: true });
  check(
    "list_nodes parity_gap filter finds the gapped acceptance",
    gapList.body?.total === 1 && gapList.body.nodes[0].id === "AC-profile-shows-avatar",
    JSON.stringify(gapList.body).slice(0, 160),
  );

  const valueList = await callTool("list_nodes", { value: "design-aesthetics" });
  check("list_nodes value filter", valueList.body?.total === 1 && valueList.body.nodes[0].id === "AC-profile-shows-avatar");

  const anchorList = await callTool("list_nodes", { anchor: "V-profile" });
  check("list_nodes anchor filter", anchorList.body?.total === 1 && anchorList.body.nodes[0].id === "AC-profile-shows-avatar");

  // --- Stake species (platform-agnostic, a kind in metadata) -----------------
  const createdStake = await callTool("create_node", {
    species: "stake",
    title: "Avatar upload feels slow",
    platforms: [],
    metadata: { stake_species: "friction" },
  });
  check(
    "create_node accepts a stake with platforms: [] (STK- id derived)",
    !createdStake.isError && createdStake.body?.node?.id === "STK-avatar-upload-feels-slow",
    JSON.stringify(createdStake.body).slice(0, 200),
  );
  check(
    "create_node persists the stake metadata",
    createdStake.body?.node?.metadata?.stake_species === "friction",
    JSON.stringify(createdStake.body?.node?.metadata),
  );

  const stakeList = await callTool("list_nodes", { species: "stake" });
  const stakeSummary = stakeList.body?.nodes?.find((n) => n.id === "STK-avatar-upload-feels-slow");
  check(
    "stake summaries carry stake_species + provenance (observed by default)",
    stakeSummary?.stake_species === "friction" && stakeSummary?.provenance === "observed",
    JSON.stringify(stakeSummary),
  );

  // --- Signals: file_request takes the generalised request.filed fields -------
  const filed = await callTool("file_request", {
    title: "Avatar upload is painfully slow",
    source: "beta-feedback",
    source_kind: "interview",
    verbatim: "I wait ages after picking a photo",
    provenance: "observed",
    stake_ids: ["STK-not-yet-qualified"],
    url: "https://example.com/interview/7",
  });
  const filedEvent = filed.body?.events?.[0];
  check(
    "file_request writes the signal fields onto request.filed",
    !filed.isError &&
      filedEvent?.type === "request.filed" &&
      filedEvent.source === "beta-feedback" &&
      filedEvent.source_kind === "interview" &&
      filedEvent.verbatim === "I wait ages after picking a photo" &&
      filedEvent.provenance === "observed" &&
      filedEvent.stake_ids?.[0] === "STK-not-yet-qualified" &&
      filedEvent.url === "https://example.com/interview/7",
    JSON.stringify(filed.body).slice(0, 300),
  );
  const auditSignal = await callTool("file_request", {
    title: "Contrast fails on the avatar picker",
    source_kind: "audit-finding",
    finding_id: "F-2026-08-SEC-web-01",
    criterion_id: "SAF-01",
  });
  check(
    "file_request carries an audit finding's finding_id and criterion_id",
    !auditSignal.isError &&
      auditSignal.body?.events?.[0]?.finding_id === "F-2026-08-SEC-web-01" &&
      auditSignal.body.events[0].criterion_id === "SAF-01" &&
      auditSignal.body.events[0].node_id === undefined,
    JSON.stringify(auditSignal.body).slice(0, 300),
  );
  const journalBeforeBad = journalLineCount(journalPath);
  const badKind = await callTool("file_request", { title: "Bad kind", source_kind: "gossip" });
  check(
    "file_request refuses an out-of-vocabulary source_kind and writes nothing",
    badKind.isError === true && journalLineCount(journalPath) === journalBeforeBad,
    JSON.stringify(badKind.body).slice(0, 200),
  );
  const filedTools = (listed.result?.tools ?? []).find((tool) => tool.name === "file_request");
  check(
    "file_request advertises source_kind as an enum and leaves source free",
    Array.isArray(filedTools?.inputSchema?.properties?.source_kind?.enum) &&
      filedTools.inputSchema.properties.source_kind.enum.includes("audit-finding") &&
      filedTools.inputSchema.properties.source.enum === undefined,
  );
  const backlogWithSignal = await callTool("get_backlog", {});
  check(
    "an unqualified signal is open in the backlog",
    backlogWithSignal.body?.requests.some((r) => r.id === filedEvent?.id),
  );

  // --- Option species (platform-agnostic, linked to its stake by addresses) --
  const createdOption = await callTool("create_node", {
    species: "option",
    title: "Compress the photo before upload",
    platforms: [],
  });
  check(
    "create_node accepts an option with platforms: [] (OPT- id derived)",
    !createdOption.isError && createdOption.body?.node?.id === "OPT-compress-the-photo-before-upload",
    JSON.stringify(createdOption.body).slice(0, 200),
  );
  const optionEdge = await callTool("add_edge", {
    source_id: "OPT-compress-the-photo-before-upload",
    target_id: "STK-avatar-upload-feels-slow",
    edge_type: "addresses",
  });
  check("add_edge accepts addresses from an option to a stake", !optionEdge.isError, JSON.stringify(optionEdge.body).slice(0, 200));
  const badOptionEdge = await callTool("add_edge", {
    source_id: "STK-avatar-upload-feels-slow",
    target_id: "OPT-compress-the-photo-before-upload",
    edge_type: "addresses",
  });
  check("add_edge refuses addresses from a stake to an option", badOptionEdge.isError === true);
  const optionList = await callTool("list_nodes", { species: "option" });
  const optionSummary = optionList.body?.nodes?.find((n) => n.id === "OPT-compress-the-photo-before-upload");
  check(
    "option summaries carry their answer types, read from the stake they address",
    JSON.stringify(optionSummary?.answer_types) === JSON.stringify(["enhancement"]),
    JSON.stringify(optionSummary),
  );

  // Qualification (done by hand here): a stake citing the signal closes it.
  const evidenced = await callTool("create_node", {
    species: "stake",
    title: "Avatar upload hangs on a slow connection",
    platforms: [],
    metadata: {
      stake_species: "friction",
      evidence: [{ event_id: filedEvent?.id, quote: "I wait ages after picking a photo", voice: "person" }],
    },
  });
  check("create_node accepts a stake with evidence", !evidenced.isError, JSON.stringify(evidenced.body).slice(0, 200));
  const backlogAfterEvidence = await callTool("get_backlog", {});
  check(
    "a signal a stake cites as evidence leaves the backlog",
    !backlogAfterEvidence.body?.requests.some((r) => r.id === filedEvent?.id) &&
      backlogAfterEvidence.body?.requests.some((r) => r.id === auditSignal.body?.events?.[0]?.id),
    JSON.stringify(backlogAfterEvidence.body?.requests?.map((r) => r.title)),
  );
  const stakeNodeView = await callTool("get_node", { node_id: "STK-avatar-upload-hangs-on-a-slow-connection" });
  check(
    "get_node on a stake lists the signal it cites in its timeline",
    stakeNodeView.body?.timeline?.some((e) => e.id === filedEvent?.id),
    JSON.stringify(stakeNodeView.body?.timeline?.map((e) => e.type)),
  );

  const coveredView = await callTool("get_node", { node_id: "V-profile" });
  check(
    "get_node exposes covered_by on views",
    coveredView.body?.covered_by?.some((s) => s.id === "AC-profile-shows-avatar"),
    JSON.stringify(coveredView.body?.covered_by),
  );

  // A view with legacy per-platform statuses must NOT satisfy acceptance-scoped filters.
  const legacyView = await callTool("create_node", {
    species: "view",
    title: "Legacy gapped view",
    status: "idea",
    platforms: ["web", "ios"],
    metadata: { platformStatuses: { ios: "live", web: "idea" } },
  });
  check("fixture setup: legacy gapped view created", !legacyView.isError, JSON.stringify(legacyView.body).slice(0, 160));

  const gapListScoped = await callTool("list_nodes", { parity_gap: true });
  check(
    "parity_gap filter excludes non-acceptance nodes with platform splits",
    gapListScoped.body?.total === 1 && gapListScoped.body.nodes[0].id === "AC-profile-shows-avatar",
    JSON.stringify(gapListScoped.body).slice(0, 200),
  );

  const gapSpecies = await callTool("list_nodes", { species: "acceptance", parity_gap: true });
  check("species + parity_gap compose", gapSpecies.body?.total === 1 && gapSpecies.body.nodes[0].id === "AC-profile-shows-avatar");

  session.close();

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll MCP server tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
