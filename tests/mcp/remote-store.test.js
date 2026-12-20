#!/usr/bin/env node

/**
 * Parity between the two MCP stores (packages/mcp/src/remote-store.ts).
 *
 * The claim slice 5 rests on is that the tool catalog is IDENTICAL in repo mode
 * and hosted mode — that a remote session is a different `Store`, not a
 * different server. These tests exercise the built server over stdio with a
 * stub HTTP server standing in for the hosted API, and assert:
 *
 *   - tools/list is byte-identical to repo mode (the catalog does not branch);
 *   - a read tool returns the same shape from the API as from a file;
 *   - a write goes to the ONE mutations endpoint, sending OPS rather than a
 *     mutated graph — so the server recomputes under its own lock and two
 *     agents cannot clobber each other;
 *   - a 422 from the server surfaces as the same refusal a local validator
 *     failure produces;
 *   - `validate_bundle` — the one read tool that reads past bundle/nodes/edges/
 *     journal — returns the SAME verdict from either store (#303);
 *   - configuration resolution: a link file is picked up, --bundle still wins,
 *     and hosted mode without a token fails loudly rather than silently
 *     serving a stale local file.
 */

const { spawn } = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const SERVER = path.join(ROOT, "packages", "mcp", "dist", "index.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log(`PASS: ${name}`);
  } else {
    failures++;
    console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const PROJECT_ID = "prj_test123";

function makeBundle() {
  return {
    schema_version: 2,
    project: {
      id: "gp",
      title: "Hosted graph",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
    nodes: [
      { id: "V-home", project_id: "gp", species: "view", title: "Home", status: "idea", platforms: ["web"] },
      { id: "V-settings", project_id: "gp", species: "view", title: "Settings", status: "live", platforms: ["web"] },
    ],
    edges: [],
  };
}

/** A stub of the hosted API, recording every request it receives. */
function startStubServer(state) {
  const server = http.createServer((req, res) => {
    state.requests.push(`${req.method} ${req.url}`);

    const auth = req.headers.authorization;
    if (auth !== `Bearer ${state.token}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }

    const json = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };

    // The two reads answer conditionally once `state.version` is set, the way
    // the real routes do: a weak ETag on every 200, a bodiless 304 when
    // `If-None-Match` still matches. Unset, they send no validator at all —
    // the store must work against a server that never offers one.
    const conditional = (etag, body) => {
      if (state.version === undefined) return json(200, body);
      if (req.headers["if-none-match"] === etag) {
        state.notModified++;
        res.writeHead(304, { etag });
        res.end();
        return undefined;
      }
      res.writeHead(200, { "content-type": "application/json", etag });
      res.end(JSON.stringify(body));
      return undefined;
    };
    if (req.url === `/api/graph/projects/${PROJECT_ID}` && req.method === "GET") {
      return conditional(`W/"${state.version}"`, { bundle: state.bundle, version: "1" });
    }
    if (req.url === `/api/graph/projects/${PROJECT_ID}/journal` && req.method === "GET") {
      return conditional(`W/"${state.version}.${state.journal.length}"`, { journal: state.journal });
    }
    if (req.url === `/api/graph/projects/${PROJECT_ID}/quality/events` && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const parsed = JSON.parse(body);
        state.receivedQualityBody = parsed;
        if (state.refuseQuality) {
          return json(422, state.refuseQuality);
        }
        return json(200, {
          events: parsed.events.map((e, i) => ({
            id: `01KN44ARM0JH4YFMX52BGKN${String(i).padStart(3, "0")}`,
            ts: "2026-01-01T00:00:00.000Z",
            actor: "arkaik-agent",
            ...e,
          })),
        });
      });
      return undefined;
    }
    // POST /journal: the backlog append. Mirrors the server — stamps the
    // envelope and appends to the journal the next GET serves. `noJournalPost`
    // plays a server from before the route (the journal route was GET only, so
    // Next answers 405); `refuseJournal` is a 422 body to answer with once.
    if (req.url === `/api/graph/projects/${PROJECT_ID}/journal` && req.method === "POST") {
      if (state.noJournalPost) return json(405, null);
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const parsed = JSON.parse(body);
        state.receivedJournalBodies.push(parsed);
        if (state.refuseJournal) {
          const refusal = state.refuseJournal;
          state.refuseJournal = undefined;
          return json(422, refusal);
        }
        const events = parsed.events.map((e, i) => ({
          id: `01KN44ARM0JH4YFMX52BGKS${String(state.journal.length + i).padStart(3, "0")}`,
          ts: "2026-11-24T00:00:00.000Z",
          actor: "arkaik-agent",
          ...e,
        }));
        state.journal.push(...events);
        return json(200, { events, warnings: [] });
      });
      return undefined;
    }
    if (req.url === `/api/graph/projects/${PROJECT_ID}/mutations` && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const parsed = JSON.parse(body);
        state.receivedOps.push(parsed.ops);
        if (state.refuseNext) {
          state.refuseNext = false;
          return json(422, {
            error: "invalid_bundle",
            errors: [{ path: "edges[0]", rule: "dangling-edge", message: "Edge target does not exist", severity: "error" }],
          });
        }
        // Mirror the server: apply nothing here, just acknowledge. The tools'
        // own result shape comes from their local applyOps.
        // A screenshot op answers with the event the server would derive:
        // `ignoresFormats` plays a deployment from before web formats, which
        // drops the field; `writesNothing` one whose slot already matched.
        const shots = parsed.ops.filter((op) => op.op === "record_screenshot" || op.op === "remove_screenshot").map((op) => ({
          id: "01KN44ARM0JH4YFMX52BGKNPKY",
          ts: "2026-01-01T00:00:00.000Z",
          actor: "arkaik-agent",
          type: op.op === "record_screenshot" ? "screenshot.recorded" : "screenshot.removed",
          node_id: op.node_id,
          platform: op.platform,
          ...(op.format !== undefined && !state.ignoresFormats ? { format: op.format } : {}),
          ...(op.op === "record_screenshot" ? { source: op.source, form: op.form, url: op.value } : {}),
        }));
        return json(200, {
          version: "2",
          nodes: state.bundle.nodes,
          edges: state.bundle.edges,
          events: state.writesNothing ? [] : shots.length > 0 ? shots : [{ id: "01KN44ARM0JH4YFMX52BGKNPKZ", ts: "2026-01-01T00:00:00.000Z", actor: "arkaik-agent", type: "node.created", node_id: "V-new", species: "view", title: "New" }],
          warnings: [],
        });
      });
      return undefined;
    }
    if (req.url === `/api/graph/projects/${PROJECT_ID}/assets` && req.method === "POST") {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const bytes = Buffer.concat(chunks);
        state.uploads.push({ bytes, contentType: req.headers["content-type"] });
        if (state.refuseUpload) return json(state.refuseUpload, { error: "unsupported_media_type", message: "The body must be a PNG, JPEG, WebP or GIF image." });
        const id = `${"a".repeat(64)}.png`;
        return json(201, { id, url: `https://arkaik.test/api/graph/projects/${PROJECT_ID}/assets/${id}`, bytes: bytes.length, content_type: "image/png" });
      });
      return undefined;
    }
    return json(404, { error: "not_found" });
  });
  return server;
}

/** Speak JSON-RPC to the built server over stdio and collect the responses. */
function rpc(env, args, messages) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [SERVER, ...args], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      const responses = out
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line));
      resolvePromise({ responses, stderr: err, code });
    });
    for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
    child.stdin.end();
  });
}

const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
const listTools = { jsonrpc: "2.0", id: 2, method: "tools/list" };
const call = (id, name, args = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const resultText = (responses, id) => {
  const found = responses.find((r) => r.id === id);
  return found?.result?.content?.[0]?.text ? JSON.parse(found.result.content[0].text) : undefined;
};
const isError = (responses, id) => responses.find((r) => r.id === id)?.result?.isError === true;

async function main() {
  if (!fs.existsSync(SERVER)) {
    console.error(`Built server not found at ${SERVER}. Run: npm run build -w arkaik-mcp`);
    process.exit(1);
  }

  const state = {
    token: "ark_aabbccddeeff_secret_with_underscores",
    bundle: makeBundle(),
    journal: [],
    requests: [],
    receivedOps: [],
    receivedJournalBodies: [],
    notModified: 0,
    refuseNext: false,
    uploads: [],
    refuseUpload: 0,
  };
  const server = startStubServer(state);
  await new Promise((r) => server.listen(0, r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arkaik-remote-"));

  try {
    const remoteEnv = { ARKAIK_URL: baseUrl, ARKAIK_TOKEN: state.token, ARKAIK_PROJECT: PROJECT_ID };

    // --- The catalog does not branch ---------------------------------------
    const remoteList = await rpc(remoteEnv, [], [initialize, listTools]);
    const remoteTools = remoteList.responses.find((r) => r.id === 2)?.result?.tools ?? [];

    // Repo mode, for comparison. A bundle on disk with no journal sidecar.
    const bundlePath = path.join(tmp, "bundle.json");
    fs.writeFileSync(bundlePath, JSON.stringify(makeBundle(), null, 2));
    const fileList = await rpc({}, ["--bundle", bundlePath], [initialize, listTools]);
    const fileTools = fileList.responses.find((r) => r.id === 2)?.result?.tools ?? [];

    check("hosted mode starts and lists tools", remoteTools.length > 0, remoteList.stderr);
    check(
      "the tool catalog is byte-identical in both modes",
      JSON.stringify(remoteTools) === JSON.stringify(fileTools),
      `${remoteTools.length} vs ${fileTools.length}`,
    );
    check("the banner names the hosted project", remoteList.stderr.includes(PROJECT_ID), remoteList.stderr.trim());

    // --- Reads come from the API -------------------------------------------
    state.requests.length = 0;
    const read = await rpc(remoteEnv, [], [initialize, call(3, "list_nodes", { species: "view" })]);
    const nodes = resultText(read.responses, 3);
    check("list_nodes returns the hosted graph", Array.isArray(nodes?.nodes) && nodes.nodes.length === 2, JSON.stringify(nodes));
    check(
      "the read went to the hosted API",
      state.requests.some((r) => r === `GET /api/graph/projects/${PROJECT_ID}`),
      state.requests.join(" | "),
    );

    const detail = await rpc(remoteEnv, [], [initialize, call(4, "get_node", { node_id: "V-home" })]);
    const node = resultText(detail.responses, 4);
    check("get_node resolves against the hosted graph", node?.node?.id === "V-home", JSON.stringify(node));

    // --- The validator gate is reachable in hosted mode (#303) -------------
    // Every other read tool touches only bundle/nodes/edges/journal, so a
    // `loaded` that merely resembled the file store's BundleValidation went
    // unnoticed until `validate_bundle` reached for `result` and crashed. The
    // skill makes this tool a hard gate, so a hosted project could not run the
    // check it is told never to skip.
    const hostedValid = await rpc(remoteEnv, [], [initialize, call(5, "validate_bundle", {})]);
    const hostedVerdict = resultText(hostedValid.responses, 5);
    // The crash was a -32603 protocol fault, not a tool error, so this asserts
    // a result came back at all — an `isError` check alone would sail past it.
    check(
      "validate_bundle answers instead of crashing in hosted mode",
      hostedVerdict !== undefined && !isError(hostedValid.responses, 5),
      JSON.stringify(hostedValid.responses.find((r) => r.id === 5)),
    );
    check(
      "the verdict is the full shape, sidecar findings included",
      hostedVerdict?.valid === true &&
        Array.isArray(hostedVerdict.errors) &&
        Array.isArray(hostedVerdict.warnings) &&
        Array.isArray(hostedVerdict.sidecarFindings),
      JSON.stringify(hostedVerdict),
    );

    // One bundle, both stores, one tool: the parity the crash broke. This is
    // the check that makes this class of drift visible at all — a file-mode-only
    // suite cannot see it.
    const fileValid = await rpc({}, ["--bundle", bundlePath], [initialize, call(5, "validate_bundle", {})]);
    const fileVerdict = resultText(fileValid.responses, 5);
    check(
      "repo mode and hosted mode return the same verdict for the same bundle",
      JSON.stringify(fileVerdict) === JSON.stringify(hostedVerdict),
      `file: ${JSON.stringify(fileVerdict)} vs hosted: ${JSON.stringify(hostedVerdict)}`,
    );

    // And it must be a real verdict, not a hardcoded "clean". Serve a graph
    // with a dangling edge and the same findings the file store would report
    // have to come back — the client holds the whole bundle, so it runs the
    // same validator over the same graph.
    const healthy = state.bundle;
    state.bundle = {
      ...makeBundle(),
      edges: [
        { id: "e-V-home-V-ghost", project_id: "gp", edge_type: "composes", source_id: "V-home", target_id: "V-ghost" },
      ],
    };
    const brokenRemote = await rpc(remoteEnv, [], [initialize, call(6, "validate_bundle", {})]);
    const brokenVerdict = resultText(brokenRemote.responses, 6);

    const brokenPath = path.join(tmp, "broken.json");
    fs.writeFileSync(brokenPath, JSON.stringify(state.bundle, null, 2));
    const brokenFile = await rpc({}, ["--bundle", brokenPath], [initialize, call(6, "validate_bundle", {})]);

    state.bundle = healthy;
    check(
      "a broken hosted graph reports invalid with pathed findings",
      brokenVerdict?.valid === false && brokenVerdict.errors.length > 0,
      JSON.stringify(brokenVerdict),
    );
    check(
      "and reports exactly what the file store reports",
      JSON.stringify(resultText(brokenFile.responses, 6)) === JSON.stringify(brokenVerdict),
      `file: ${JSON.stringify(resultText(brokenFile.responses, 6))} vs hosted: ${JSON.stringify(brokenVerdict)}`,
    );

    // --- Writes send OPS, not a mutated graph ------------------------------
    state.receivedOps.length = 0;
    const write = await rpc(
      remoteEnv,
      [],
      [initialize, call(7, "create_node", { species: "view", title: "Brand New", platforms: ["web"] })],
    );
    const created = resultText(write.responses, 7);
    check("create_node succeeds against the hosted API", created?.node?.id === "V-brand-new", JSON.stringify(created));
    check("the write reached the mutations endpoint", state.receivedOps.length === 1, JSON.stringify(state.requests));
    check(
      "the payload is ops, not a mutated graph",
      state.receivedOps[0]?.[0]?.op === "create_node" && state.receivedOps[0][0].node?.id === "V-brand-new",
      JSON.stringify(state.receivedOps[0]),
    );
    check(
      "no whole-graph body was sent (the server recomputes under its own lock)",
      !JSON.stringify(state.receivedOps[0]).includes("V-settings"),
      JSON.stringify(state.receivedOps[0]).slice(0, 200),
    );

    // --- file_request → qualify_signal → promote_signal, hosted ------------
    // file_request has no ops: it goes to POST /journal, and the id the server
    // returns is the signal_id the next two tools resolve off the journal.
    const journalBefore = state.journal.length;
    state.receivedOps.length = 0;
    const filed = await rpc(remoteEnv, [], [
      initialize,
      call(60, "file_request", { title: "The toggle is buried", source_kind: "feedback", verbatim: "I never find the toggle" }),
    ]);
    const filedBody = resultText(filed.responses, 60);
    const signalId = filedBody?.events?.[0]?.id;
    check("file_request succeeds against the hosted API", !isError(filed.responses, 60) && filedBody?.events?.[0]?.type === "request.filed" && typeof signalId === "string", JSON.stringify(filedBody));
    const sent = state.receivedJournalBodies.at(-1)?.events?.[0];
    check(
      "it posted the event to /journal, without an envelope",
      sent?.type === "request.filed" && sent.verbatim === "I never find the toggle" && !("id" in sent) && !("ts" in sent) && !("actor" in sent),
      JSON.stringify(state.receivedJournalBodies.at(-1)),
    );
    check("and sent no ops", state.receivedOps.length === 0, JSON.stringify(state.receivedOps));
    check("the server journal grew by one", state.journal.length === journalBefore + 1);

    const idea = await rpc(remoteEnv, [], [initialize, call(61, "propose_idea", { title: "Offline mode" })]);
    check("propose_idea succeeds against the hosted API", resultText(idea.responses, 61)?.events?.[0]?.type === "idea.proposed", JSON.stringify(resultText(idea.responses, 61)));

    const FEEL = { scope: "product", facing: "value", expectation: "as-designed" };
    const flow = await rpc(remoteEnv, [], [
      initialize,
      call(62, "get_backlog"),
      call(63, "qualify_signal", { signal_id: signalId, ...FEEL }),
      call(64, "promote_signal", { signal_id: signalId, ...FEEL, create: true, stake_title: "I find the toggle where I look" }),
    ]);
    const backlog = resultText(flow.responses, 62);
    check("get_backlog lists the hosted signal", backlog?.requests?.some((r) => r.id === signalId), JSON.stringify(backlog).slice(0, 300));
    const qualified = resultText(flow.responses, 63);
    check("qualify_signal resolves it by signal_id", !isError(flow.responses, 63) && qualified?.signal?.event_id === signalId, JSON.stringify(qualified).slice(0, 300));
    const promotedSignal = resultText(flow.responses, 64);
    const stakeOp = state.receivedOps.at(-1)?.[0];
    check("promote_signal creates the stake from it", !isError(flow.responses, 64) && promotedSignal?.action === "create" && stakeOp?.node?.species === "stake", JSON.stringify(promotedSignal).slice(0, 300));
    check(
      "the stake's evidence carries the signal's event_id and its verbatim",
      stakeOp?.node?.metadata?.evidence?.[0]?.event_id === signalId && stakeOp.node.metadata.evidence[0].quote === "I never find the toggle",
      JSON.stringify(stakeOp?.node?.metadata),
    );

    // --- a refused filing, and an older server -------------------------------
    state.refuseJournal = { error: "refused", message: "entry 0: unknown_node", refusals: [{ index: 0, reason: "unknown_node", detail: 'node_id "V-x" is not a node of this project' }] };
    const refusedFiling = await rpc(remoteEnv, [], [initialize, call(65, "file_request", { title: "x", node_id: "V-x" })]);
    const refusedText = refusedFiling.responses.find((r) => r.id === 65)?.result?.content?.[0]?.text ?? "";
    check("a 422 from /journal surfaces as a refusal naming the reason", isError(refusedFiling.responses, 65) && /unknown_node/.test(refusedText), refusedText);

    state.noJournalPost = true;
    const oldServer = await rpc(remoteEnv, [], [initialize, call(66, "file_request", { title: "On an old server" })]);
    state.noJournalPost = false;
    const oldText = oldServer.responses.find((r) => r.id === 66)?.result?.content?.[0]?.text ?? "";
    check(
      "a server without POST /journal (405) is refused loudly, naming the fix",
      isError(oldServer.responses, 66) && /remote-unsupported/.test(oldText) && /Update the server/.test(oldText),
      oldText,
    );
    // Restore the stub's journal so the counts below are the ones they expect.
    state.journal.length = journalBefore;
    state.receivedOps.length = 0;

    // --- promote_signal is ops-only, so it works hosted ---------------------
    // Promoting an inline signal writes a node and its edge, which the
    // mutations route accepts.
    state.receivedOps.length = 0;
    const promoted = await rpc(
      remoteEnv,
      [],
      [
        initialize,
        call(70, "promote_signal", {
          title: "Settings hide the toggle",
          scope: "product",
          facing: "value",
          expectation: "as-designed",
          anchors: ["V-settings"],
          create: true,
          stake_title: "I find the toggle where I look for it",
        }),
      ],
    );
    const promotedBody = resultText(promoted.responses, 70);
    check("promote_signal succeeds against the hosted API", promotedBody?.action === "create" && promotedBody.stake_id === "STK-i-find-the-toggle-where-i-look-for-it", JSON.stringify(promotedBody));
    check(
      "it sent ops: a stake node and its concerns edge",
      state.receivedOps.length === 1 &&
        state.receivedOps[0][0]?.op === "create_node" &&
        state.receivedOps[0][0].node.species === "stake" &&
        state.receivedOps[0][1]?.op === "create_edge" &&
        state.receivedOps[0][1].edge.edge_type === "concerns",
      JSON.stringify(state.receivedOps[0]),
    );

    // --- decide_option is ops-only too -------------------------------------
    // Selecting an option writes a decision node and its two edges: ops the
    // mutations route accepts, so a hosted session can decide. The stake and its
    // options are added to the stub's graph for this call only, so the node
    // counts the cache checks below rely on do not move.
    const hostedNodes = state.bundle.nodes.length;
    state.bundle.nodes.push(
      { id: "STK-slow-toggle", project_id: "gp", species: "stake", title: "Slow toggle", status: "discovery", platforms: [], metadata: { stake_species: "friction" } },
      { id: "OPT-move-toggle", project_id: "gp", species: "option", title: "Move the toggle", status: "idea", platforms: [] },
    );
    state.bundle.edges.push({ id: "e-OPT-move-toggle-STK-slow-toggle", project_id: "gp", source_id: "OPT-move-toggle", target_id: "STK-slow-toggle", edge_type: "addresses" });
    state.receivedOps.length = 0;
    const decided = await rpc(
      remoteEnv,
      [],
      [initialize, call(71, "decide_option", { stake_id: "STK-slow-toggle", option_id: "OPT-move-toggle", reason: "It is where people look." })],
    );
    state.bundle.nodes.length = hostedNodes;
    state.bundle.edges.pop();
    const decidedBody = resultText(decided.responses, 71);
    check(
      "decide_option succeeds against the hosted API",
      decidedBody?.action === "decide" && decidedBody.decision_id === "DEC-select-move-the-toggle-for-slow-toggle",
      JSON.stringify(decidedBody),
    );
    check(
      "it sent ops: a decision node, an impacts edge and a generates edge",
      state.receivedOps.length === 1 &&
        state.receivedOps[0][0]?.op === "create_node" &&
        state.receivedOps[0][0].node.species === "decision" &&
        state.receivedOps[0][1]?.op === "create_edge" &&
        state.receivedOps[0][1].edge.edge_type === "impacts" &&
        state.receivedOps[0][2]?.op === "create_edge" &&
        state.receivedOps[0][2].edge.edge_type === "generates",
      JSON.stringify(state.receivedOps[0]),
    );

    // --- stake_proof reads the hosted sections ------------------------------
    // A read, so there are no ops to send. What it needs is the same as in a
    // repo, from the places a hosted session has them: the nodes and edges, the
    // journal, and the quality section the bundle embeds. A requirement scored
    // after it was raised is verified; without the section it is only promised.
    const proofCounts = { nodes: state.bundle.nodes.length, edges: state.bundle.edges.length, journal: state.journal.length };
    state.bundle.nodes.push(
      { id: "STK-safe", project_id: "gp", species: "stake", title: "Checkout is safe", status: "discovery", platforms: [], metadata: { stake_species: "requirement", catalog: { source: "kritik", id: "SAF-01" } } },
      { id: "OPT-safe", project_id: "gp", species: "option", title: "Audit checkout", status: "idea", platforms: [] },
      { id: "DEC-safe", project_id: "gp", species: "decision", title: "Audit it", status: "backlog", platforms: [], metadata: { decision_status: "approved" } },
    );
    state.bundle.edges.push(
      { id: "e-OPT-safe-STK-safe", project_id: "gp", source_id: "OPT-safe", target_id: "STK-safe", edge_type: "addresses" },
      { id: "e-DEC-safe-STK-safe", project_id: "gp", source_id: "DEC-safe", target_id: "STK-safe", edge_type: "impacts" },
      { id: "e-DEC-safe-OPT-safe", project_id: "gp", source_id: "DEC-safe", target_id: "OPT-safe", edge_type: "generates" },
    );
    state.journal.push({ id: "01KN44ARM0JH4YFMX52BGKNPR1", ts: "2026-02-01T00:00:00.000Z", type: "node.created", node_id: "STK-safe", species: "stake", title: "Checkout is safe" });
    const asked = { stake_id: "STK-safe", now: "2026-06-01T00:00:00.000Z" };
    const bare = await rpc(remoteEnv, [], [initialize, call(72, "stake_proof", asked)]);
    const bareProof = resultText(bare.responses, 72)?.stake;
    check("stake_proof answers against the hosted API", bareProof?.stake_id === "STK-safe" && !isError(bare.responses, 72), JSON.stringify(resultText(bare.responses, 72)));
    check("with no quality section a hosted requirement is only promised", bareProof?.state === "promised" && bareProof.answer?.option_id === "OPT-safe", JSON.stringify(bareProof));
    state.bundle.quality = {
      framework_version: "0.1.0",
      profile: { surfaces: [{ id: "web", title: "Web", platforms: ["web"] }] },
      assessments: [{ criterion_id: "SAF-01", surface: "web", level: 3, evidence: "src/pay.ts:1", audit_id: "2026-03", ts: "2026-03-01T00:00:00.000Z" }],
      findings: [],
    };
    const scored = await rpc(remoteEnv, [], [initialize, call(73, "stake_proof", asked), call(74, "stake_proof", { now: asked.now })]);
    const scoredProof = resultText(scored.responses, 73)?.stake;
    check("with the section's score dated after it was raised it is addressed", scoredProof?.state === "addressed" && scoredProof.cells[0]?.verified === true, JSON.stringify(scoredProof));
    const everyStake = resultText(scored.responses, 74);
    check("and every stake in the hosted graph is read, with a count per state", everyStake?.count === 1 && everyStake.counts?.addressed === 1, JSON.stringify(everyStake?.counts));
    check("a read sends no ops", state.receivedOps.length === 1 && state.receivedOps[0][0]?.op === "create_node", JSON.stringify(state.receivedOps.map((ops) => ops.length)));
    delete state.bundle.quality;
    state.bundle.nodes.length = proofCounts.nodes;
    state.bundle.edges.length = proofCounts.edges;
    state.journal.length = proofCounts.journal;

    // --- A server refusal reads like a local one ---------------------------
    state.refuseNext = true;
    const refused = await rpc(
      remoteEnv,
      [],
      [initialize, call(8, "create_node", { species: "view", title: "Doomed", platforms: ["web"] })],
    );
    check("a 422 from the server becomes a tool error", isError(refused.responses, 8));
    const refusalBody = resultText(refused.responses, 8);
    check(
      "the refusal carries the server's pathed findings",
      JSON.stringify(refusalBody).includes("dangling-edge"),
      JSON.stringify(refusalBody),
    );

    // --- Configuration resolution ------------------------------------------
    const linkDir = path.join(tmp, "linked");
    fs.mkdirSync(path.join(linkDir, "docs", "arkaik"), { recursive: true });
    fs.writeFileSync(
      path.join(linkDir, "docs", "arkaik", "arkaik.json"),
      JSON.stringify({ project_id: PROJECT_ID, remote: baseUrl }, null, 2),
    );

    const linked = await rpc(
      { ARKAIK_TOKEN: state.token },
      [],
      [initialize, listTools],
    );
    // cwd matters for the link file, so run it from the linked directory.
    const linkedFromDir = await new Promise((resolvePromise) => {
      const child = spawn(process.execPath, [SERVER], {
        cwd: linkDir,
        env: { ...process.env, ARKAIK_TOKEN: state.token },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let err = "";
      child.stderr.on("data", (d) => (err += d));
      child.on("close", () => resolvePromise(err));
      child.stdin.end();
    });
    check(
      "a link file alone selects hosted mode",
      linkedFromDir.includes(PROJECT_ID),
      linkedFromDir.trim(),
    );
    void linked;

    // --bundle must still win, so an explicit path is never overridden.
    const explicitBundle = await new Promise((resolvePromise) => {
      const child = spawn(process.execPath, [SERVER, "--bundle", bundlePath], {
        cwd: linkDir,
        env: { ...process.env, ARKAIK_TOKEN: state.token },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let err = "";
      child.stderr.on("data", (d) => (err += d));
      child.on("close", () => resolvePromise(err));
      child.stdin.end();
    });
    check(
      "--bundle overrides a link file",
      explicitBundle.includes("bundle:") && !explicitBundle.includes(PROJECT_ID),
      explicitBundle.trim(),
    );

    // Hosted mode with no token must fail loudly. Silently serving a stale
    // local file is the failure an agent cannot notice.
    const noToken = await new Promise((resolvePromise) => {
      const child = spawn(process.execPath, [SERVER], {
        cwd: linkDir,
        env: { ...process.env, ARKAIK_TOKEN: "", ARKAIK_PROJECT: "" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let err = "";
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (code) => resolvePromise({ err, code }));
      child.stdin.end();
    });
    check("a linked repo with no token exits non-zero", noToken.code === 1, String(noToken.code));
    check("and says which variable is missing", noToken.err.includes("ARKAIK_TOKEN"), noToken.err.trim());

    // --- A bad token surfaces as an actionable error -----------------------
    const badToken = await rpc(
      { ARKAIK_URL: baseUrl, ARKAIK_TOKEN: "ark_deadbeef_nope", ARKAIK_PROJECT: PROJECT_ID },
      [],
      [initialize, call(9, "list_nodes", {})],
    );
    check("an invalid token produces a tool error", isError(badToken.responses, 9));
    check(
      "the error points at the token, not at a parse failure",
      JSON.stringify(resultText(badToken.responses, 9)).includes("ARKAIK_TOKEN"),
      JSON.stringify(resultText(badToken.responses, 9)),
    );
    // --- appendQualityEvents (Task 6) ---------------------------------------
    // The built server's kritik tools don't call this yet (Tasks 7-8), so
    // there is no tool path to reach it over stdio; exercised directly
    // against the store module instead.
    const { loadRemoteStore } = require("./load-remote-store");
    const { createRemoteStore } = loadRemoteStore();
    const directStore = createRemoteStore({ baseUrl, projectId: PROJECT_ID, token: state.token });

    const qualityInputs = [{ type: "quality.finding.resolved", finding_id: "F-1", resolved_by: "alexis" }];
    const qualityEvents = await directStore.appendQualityEvents(qualityInputs);
    check(
      "appendQualityEvents sends { events: inputs } and resolves with the stamped events",
      JSON.stringify(state.receivedQualityBody) === JSON.stringify({ events: qualityInputs }) &&
        Array.isArray(qualityEvents) &&
        qualityEvents.length === 1 &&
        qualityEvents[0].finding_id === "F-1",
      JSON.stringify({ receivedQualityBody: state.receivedQualityBody, qualityEvents }),
    );

    state.refuseQuality = {
      error: "refused",
      refusals: [{ finding_id: "F-9", reason: "unknown_finding" }],
    };
    let refusalError;
    try {
      await directStore.appendQualityEvents([{ type: "quality.finding.resolved", finding_id: "F-9" }]);
    } catch (err) {
      refusalError = err;
    }
    check(
      "a 422 refusal rejects with an error naming the finding id and reason",
      refusalError instanceof Error &&
        refusalError.message.includes("F-9") &&
        refusalError.message.includes("unknown_finding"),
      String(refusalError),
    );
    state.refuseQuality = null;

    // --- widened inputs and richer refusals (Task 12) -----------------------
    // A score or a scoped completion names no finding — the refusal falls
    // back to "entry <index>", and a detail (when the server sends one) is
    // appended after an em dash.
    state.refuseQuality = {
      error: "refused",
      refusals: [{ index: 0, reason: "out_of_scope", detail: "1 cell to re-score…" }],
    };
    let scopeRefusalError;
    try {
      await directStore.appendQualityEvents([
        { type: "quality.assessment.scored", criterion_id: "SEC-01", surface: "web", level: 3, evidence: "x" },
      ]);
    } catch (err) {
      scopeRefusalError = err;
    }
    check(
      "a finding-less refusal names the entry index and carries the server's detail",
      scopeRefusalError instanceof Error &&
        scopeRefusalError.message.includes("entry 0: out_of_scope — 1 cell to re-score"),
      String(scopeRefusalError),
    );
    state.refuseQuality = null;

    // A batch is all-or-nothing (mirrors persistMutation) — a two-entry
    // refusal must read as two, joined by "; ", not run together or dropped
    // down to one.
    state.refuseQuality = {
      error: "refused",
      refusals: [
        { index: 0, finding_id: "F-1", reason: "not_open" },
        { index: 1, reason: "no_baseline", detail: "restore the audit first" },
      ],
    };
    let twoRefusalError;
    try {
      await directStore.appendQualityEvents([
        { type: "quality.finding.resolved", finding_id: "F-1" },
        { type: "quality.assessment.scored", criterion_id: "SEC-01", surface: "web", level: 1, evidence: "x" },
      ]);
    } catch (err) {
      twoRefusalError = err;
    }
    check(
      "a two-entry refusal is joined with '; ', not run together or dropped",
      twoRefusalError instanceof Error &&
        twoRefusalError.message ===
          "Quality events refused — F-1: not_open; entry 1: no_baseline — restore the audit first",
      String(twoRefusalError),
    );
    state.refuseQuality = null;

    // --- Conditional reads ---------------------------------------------------
    // Every tool call loads, and a load used to pull the whole bundle AND the
    // whole journal again — hundreds of full downloads in one agent session,
    // enough to exhaust the hosted database's transfer quota. The routes
    // already answer `If-None-Match` with a bodiless 304; the store has to ask.
    state.version = "1";
    state.notModified = 0;
    const cachingStore = createRemoteStore({ baseUrl, projectId: PROJECT_ID, token: state.token });
    const first = await cachingStore.load();
    const second = await cachingStore.load();
    check(
      "a second load with nothing changed is answered by two 304s",
      state.notModified === 2,
      `${state.notModified} not-modified answer(s)`,
    );
    check(
      "and still returns the full graph and journal",
      second.nodes.length === 2 && Array.isArray(second.journal) && second.project.title === "Hosted graph",
      JSON.stringify({ nodes: second.nodes.length, journal: second.journal }),
    );

    // Tools mutate what `load()` hands them. A cached copy they could reach
    // would carry a refused or half-applied change into the next call.
    first.nodes.push({ id: "V-leak" });
    second.nodes.push({ id: "V-leak-2" });
    const third = await cachingStore.load();
    check(
      "a load never returns an object an earlier caller could have mutated",
      third.nodes.length === 2 && third.nodes !== second.nodes,
      JSON.stringify(third.nodes.map((n) => n.id)),
    );

    // A write moves the server's version; the next load must see it.
    state.version = "2";
    state.bundle = { ...makeBundle(), nodes: [...makeBundle().nodes, { id: "V-new", project_id: "gp", species: "view", title: "New", status: "idea", platforms: ["web"] }] };
    state.notModified = 0;
    const changed = await cachingStore.load();
    state.bundle = makeBundle();
    check(
      "a changed validator brings the fresh body",
      state.notModified === 0 && changed.nodes.some((n) => n.id === "V-new"),
      JSON.stringify({ notModified: state.notModified, nodes: changed.nodes.map((n) => n.id) }),
    );
    state.version = undefined;

    // --- Screenshot uploads (hosted storage, spec 2026-12-19) ---------------
    // Upload first, get the authenticated URL, then record it: the agent's
    // story. The bytes go raw to POST …/assets; the record is the ordinary
    // record_screenshot op carrying that URL.
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 9, 9]);
    const pngPath = path.join(tmp, "home.png");
    fs.writeFileSync(pngPath, png);

    state.uploads.length = 0;
    const uploaded = await rpc(remoteEnv, [], [initialize, call(40, "upload_screenshot", { file: pngPath })]);
    const uploadBody = resultText(uploaded.responses, 40);
    check(
      "upload_screenshot posts the file's bytes to the assets route",
      state.uploads.length === 1 && state.uploads[0].bytes.equals(png) && state.uploads[0].contentType === "application/octet-stream",
      JSON.stringify(state.requests.slice(-3)),
    );
    check(
      "upload_screenshot answers the authenticated url",
      uploadBody?.url === `https://arkaik.test/api/graph/projects/${PROJECT_ID}/assets/${"a".repeat(64)}.png` && uploadBody?.id === `${"a".repeat(64)}.png`,
      JSON.stringify(uploaded.responses.find((r) => r.id === 40)),
    );

    state.uploads.length = 0;
    state.receivedOps.length = 0;
    const recordedFile = await rpc(remoteEnv, [], [initialize, call(41, "record_screenshot", { node_id: "V-home", platform: "web", file: pngPath })]);
    const recordedOps = state.receivedOps[0] ?? [];
    check(
      "record_screenshot with a file uploads, then records the returned url",
      state.uploads.length === 1 &&
        recordedOps.length === 1 &&
        recordedOps[0].op === "record_screenshot" &&
        recordedOps[0].form === "url" &&
        recordedOps[0].source === "manual" &&
        recordedOps[0].value === uploadBody?.url,
      JSON.stringify({ ops: recordedOps, res: recordedFile.responses.find((r) => r.id === 41) }),
    );

    state.uploads.length = 0;
    state.receivedOps.length = 0;
    const recordedFormatFile = await rpc(remoteEnv, [], [initialize, call(48, "record_screenshot", { node_id: "V-home", platform: "web", format: "mobile", file: pngPath })]);
    const formatOps = state.receivedOps[0] ?? [];
    check(
      "record_screenshot with a file and a format uploads, then records the url for that format",
      state.uploads.length === 1 && formatOps.length === 1 && formatOps[0].op === "record_screenshot" && formatOps[0].format === "mobile" && formatOps[0].form === "url" && formatOps[0].value === uploadBody?.url,
      JSON.stringify({ ops: formatOps, res: recordedFormatFile.responses.find((r) => r.id === 48) }),
    );
    state.uploads.length = 0;
    state.receivedOps.length = 0;
    const misplaced = await rpc(remoteEnv, [], [initialize, call(49, "record_screenshot", { node_id: "V-home", platform: "ios", format: "mobile", file: pngPath })]);
    const misplacedText = misplaced.responses.find((r) => r.id === 49)?.result?.content?.[0]?.text ?? "";
    check(
      "record_screenshot refuses a format on a native platform before uploading the file",
      isError(misplaced.responses, 49) && /format_not_applicable/.test(misplacedText) && state.uploads.length === 0 && state.receivedOps.length === 0,
      JSON.stringify({ uploads: state.uploads.length, ops: state.receivedOps, text: misplacedText }),
    );
    check("without a format the recorded op carries no format key", recordedOps.length === 1 && !("format" in recordedOps[0]), JSON.stringify(recordedOps));

    // --- A deployment from before web formats ------------------------------
    // It ignores `format` and writes the PLAIN web slot, so the answer has to
    // come from the server's own events, never from the local outcome.
    const servedBundle = state.bundle;
    state.bundle = makeBundle();
    state.bundle.nodes[0].metadata = {
      platformScreenshots: { web: "https://x.test/w.png" },
      webFormatScreenshots: { desktop: "https://x.test/d.png" },
    };
    const formatCalls = [
      ["record_screenshot", { node_id: "V-home", platform: "web", format: "mobile", form: "url", value: "https://x.test/m.png" }],
      ["remove_screenshot", { node_id: "V-home", platform: "web", format: "desktop" }],
    ];
    const shotCall = async (name, args) => {
      const { responses } = await rpc(remoteEnv, [], [initialize, call(50, name, args)]);
      return { failed: isError(responses, 50), text: responses.find((r) => r.id === 50)?.result?.content?.[0]?.text ?? "" };
    };
    for (const [name, args] of formatCalls) {
      const honoured = await shotCall(name, args);
      check(`${name}: a server that honours the format is a success`, !honoured.failed && JSON.parse(honoured.text).events[0].format === args.format, honoured.text);

      state.ignoresFormats = true;
      const ignored = await shotCall(name, args);
      const { format: _format, ...plainArgs } = args;
      const plain = await shotCall(name, plainArgs);
      state.ignoresFormats = false;
      check(
        `${name}: a server that ignores the format is a tool error naming the plain web screenshot`,
        ignored.failed && /predates web formats/.test(ignored.text) && /plain web screenshot of V-home was changed instead/.test(ignored.text),
        ignored.text,
      );
      check(`${name}: without a format the same old server is a success`, !plain.failed, plain.text);

      state.writesNothing = true;
      const silent = await shotCall(name, args);
      state.writesNothing = false;
      check(
        `${name}: a server that wrote nothing for the format is a tool error that claims no change`,
        silent.failed && /wrote nothing/.test(silent.text) && !/was changed instead/.test(silent.text),
        silent.text,
      );
    }
    state.bundle = servedBundle;

    state.uploads.length = 0;
    const both = await rpc(remoteEnv, [], [initialize, call(42, "record_screenshot", { node_id: "V-home", platform: "web", file: pngPath, form: "url", value: "https://x.test/a.png" })]);
    check("record_screenshot refuses a file together with form/value", isError(both.responses, 42) && state.uploads.length === 0);

    state.refuseUpload = 415;
    const refusedUpload = await rpc(remoteEnv, [], [initialize, call(43, "upload_screenshot", { file: pngPath })]);
    state.refuseUpload = 0;
    const uploadRefusedText = refusedUpload.responses.find((r) => r.id === 43)?.result?.content?.[0]?.text ?? "";
    check("a refused upload is a tool error carrying the server's message", isError(refusedUpload.responses, 43) && uploadRefusedText.includes("PNG, JPEG, WebP or GIF"), uploadRefusedText);

    const missing = await rpc(remoteEnv, [], [initialize, call(44, "upload_screenshot", { file: path.join(tmp, "nope.png") })]);
    check("a missing file is a tool error", isError(missing.responses, 44));

    const secretPath = path.join(tmp, "id_rsa");
    fs.writeFileSync(secretPath, "-----BEGIN OPENSSH PRIVATE KEY-----\nnot really\n");
    state.uploads.length = 0;
    const notImage = await rpc(remoteEnv, [], [initialize, call(46, "upload_screenshot", { file: secretPath })]);
    check("a file that is not an image is refused locally, and never sent", isError(notImage.responses, 46) && state.uploads.length === 0);

    const bigPath = path.join(tmp, "big.png");
    const big = Buffer.alloc(4 * 1024 * 1024 + 1);
    png.copy(big);
    fs.writeFileSync(bigPath, big);
    const tooBig = await rpc(remoteEnv, [], [initialize, call(47, "upload_screenshot", { file: bigPath })]);
    check("a file over 4 MB is refused locally, and never sent", isError(tooBig.responses, 47) && state.uploads.length === 0);

    const dirUpload = await rpc(remoteEnv, [], [initialize, call(48, "upload_screenshot", { file: tmp })]);
    check("a directory is refused locally", isError(dirUpload.responses, 48) && state.uploads.length === 0);

    const repoUpload = await rpc({}, ["--bundle", bundlePath], [initialize, call(45, "upload_screenshot", { file: pngPath })]);
    const repoText = repoUpload.responses.find((r) => r.id === 45)?.result?.content?.[0]?.text ?? "";
    check("upload_screenshot refuses in repo mode", isError(repoUpload.responses, 45) && /hosted/i.test(repoText), repoText);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  if (failures > 0) {
    console.error(`\n${failures} remote-store check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll remote-store checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
