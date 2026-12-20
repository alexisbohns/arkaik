#!/usr/bin/env node

/**
 * Journey graph golden parity — pins buildJourneyGraph's output over the
 * Pebbles seed to the counts verified against the live canvas before the
 * extraction (22 base nodes collapsed; 25 with the first top-level flow
 * expanded). Guards the canvas-page → journey-graph.ts decomposition.
 */

const fs = require("fs");
const path = require("path");
const { loadJourneyGraph, BUILD_DIR } = require("./load-journey-graph");

const {
  buildJourneyGraph,
  buildNodeFindingIndex,
  buildSystemGraph,
  getBaseNodeId,
  computeComposeClosure,
  computeViewApiRelations,
  resolveJourneySelection,
  computeMapCounts,
  resolveProductScope,
  buildProductUsageIndex,
  estimateJourneyCardSize,
} = loadJourneyGraph();

let failures = 0;
function assert(cond, message) {
  if (cond) console.log(`PASS: ${message}`);
  else {
    failures++;
    console.log(`FAIL: ${message}`);
  }
}

const ROOT = path.join(__dirname, "..", "..");
const bundle = JSON.parse(fs.readFileSync(path.join(ROOT, "seed", "pebbles.json"), "utf8"));

const dataNodes = bundle.nodes;
const dataEdges = bundle.edges;
const nodesById = new Map(dataNodes.map((node) => [node.id, node]));

const composeChildIdsByParent = new Map();
const composeParentByChild = new Map();
for (const edge of dataEdges) {
  if (edge.edge_type !== "composes") continue;
  const children = composeChildIdsByParent.get(edge.source_id) ?? [];
  children.push(edge.target_id);
  composeChildIdsByParent.set(edge.source_id, children);
  if (!composeParentByChild.has(edge.target_id)) {
    composeParentByChild.set(edge.target_id, edge.source_id);
  }
}

const explicitRootNode = nodesById.get(bundle.project.root_node_id) ?? null;
assert(explicitRootNode !== null, "seed root resolves (V-landing)");

const composeClosure = computeComposeClosure(explicitRootNode, composeChildIdsByParent, nodesById);
assert(composeClosure.pairs.length === 21, `compose closure walks 21 pairs (got ${composeClosure.pairs.length})`);
assert(composeClosure.flowIds.size === 8, `8 top-level flows discovered (got ${composeClosure.flowIds.size})`);
const [firstTopLevelFlowId] = composeClosure.flowIds;
assert(firstTopLevelFlowId === "F-record-pebble", `first top-level flow is F-record-pebble (got ${firstTopLevelFlowId})`);

const viewApiRelationsByViewId = computeViewApiRelations(dataEdges, nodesById);

// --- `calls` projects onto the View card in both directions (issue #317) ----
// The inbound half shipped with the API popover but no bundle ever carried the
// shape, so nothing pinned it until the validator was taught to admit it.
{
  const view = { id: "V-feed", species: "view", title: "Feed", status: "live" };
  const push = { id: "API-stream", species: "api-endpoint", title: "Stream", status: "live" };
  const fetch = { id: "API-page", species: "api-endpoint", title: "Page", status: "development" };
  const byId = new Map([view, push, fetch].map((node) => [node.id, node]));

  const relations = computeViewApiRelations(
    [
      { id: "e1", edge_type: "calls", source_id: push.id, target_id: view.id },
      { id: "e2", edge_type: "calls", source_id: view.id, target_id: fetch.id },
    ],
    byId,
  );

  const projected = relations.get("V-feed");
  assert(projected !== undefined, "a view with calls edges in both directions is projected");
  assert(
    projected.inbound.length === 1 && projected.inbound[0].apiId === "API-stream",
    "api-endpoint → view projects as the view's inbound/read affordance",
  );
  assert(
    projected.outbound.length === 1 && projected.outbound[0].apiId === "API-page",
    "view → api-endpoint projects as the view's outbound/write affordance",
  );
  assert(
    projected.inbound[0].status === "live" && projected.outbound[0].status === "development",
    "each relation carries its own endpoint's status, not the view's",
  );

  const deduped = computeViewApiRelations(
    [
      { id: "e1", edge_type: "calls", source_id: push.id, target_id: view.id },
      { id: "e1-again", edge_type: "calls", source_id: push.id, target_id: view.id },
    ],
    byId,
  );
  assert(
    deduped.get("V-feed").inbound.length === 1,
    "a duplicated inbound edge lists the endpoint once",
  );
}

const baseParams = {
  dataNodes,
  dataEdges,
  nodesById,
  composeParentByChild,
  explicitRootNode,
  composeClosure,
  display: { images: true, flow_platforms: "bars", view_platforms: "rows" },
  viewApiRelationsByViewId,
};

// --- Collapsed: the base closure, golden count from the live canvas ---------
{
  const graph = buildJourneyGraph({ ...baseParams, expandedFlows: new Set() });
  assert(graph.nodes.length === 22, `collapsed journey renders 22 nodes (got ${graph.nodes.length})`);
  assert(
    graph.edges.filter((edge) => edge.type === "compose").length === 21,
    "collapsed journey draws one compose edge per closure pair",
  );

  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  assert(
    graph.edges.every((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target)),
    "every edge endpoint is a rendered node",
  );
  assert(
    graph.nodes.every((node) => !Object.values(node.data).some((value) => typeof value === "function")),
    "headless build carries no function props (serializable golden output)",
  );
}

// --- First flow expanded: golden count from the live canvas -----------------
{
  const graph = buildJourneyGraph({ ...baseParams, expandedFlows: new Set([firstTopLevelFlowId]) });
  assert(graph.nodes.length === 25, `expanded journey renders 25 nodes (got ${graph.nodes.length})`);

  const visualNodes = graph.nodes.filter((node) => node.id.includes(`@root:${firstTopLevelFlowId}:`));
  assert(
    visualNodes.length === 3,
    `F-record-pebble expands into 3 playlist visual nodes (got ${visualNodes.length})`,
  );

  const expandedFlowNode = graph.nodes.find((node) => node.id === firstTopLevelFlowId);
  assert(expandedFlowNode?.data.expanded === true, "the expanded flow card carries expanded: true");
}

// --- Determinism -------------------------------------------------------------
{
  const first = buildJourneyGraph({ ...baseParams, expandedFlows: new Set([firstTopLevelFlowId]) });
  const second = buildJourneyGraph({ ...baseParams, expandedFlows: new Set([firstTopLevelFlowId]) });
  assert(JSON.stringify(first) === JSON.stringify(second), "builds are deterministic");
}

// --- Fallback branch: no explicit root → parentless flow/view roots ---------
{
  const graph = buildJourneyGraph({
    ...baseParams,
    explicitRootNode: null,
    composeClosure: { pairs: [], flowIds: new Set() },
    expandedFlows: new Set(),
  });
  const orphanFlows = graph.nodes.filter((node) => ["F-legal-consent", "F-swap-glyph"].includes(node.id));
  assert(orphanFlows.length === 2, "no-root fallback surfaces the orphan flows");
}

// === Product scope ==========================================================
//
// The bug: scoped to Admin — a web-only product with four views, no flows and
// no `root_node_id` — the Journey drew the *app* product's 22 nodes, because
// `JourneyMap` passed every node to `buildJourneyGraph` (`buildSystemGraph`
// has always filtered) and the anchor chain fell through Admin's missing
// anchor to `project.root_node_id`, which is the app's front door. The card
// beside it advertised a third number again. All three answers are resolved by
// `resolveJourneySelection`, which is what the canvas and both count sites now
// call.

const scopeOf = (productId, project = bundle.project) => resolveProductScope({ project }, productId);
const usageIndex = buildProductUsageIndex(dataNodes, dataEdges);
const productGraph = { edges: dataEdges, nodesById, usageIndex };

const JOURNEY = { id: "journey", title: "Journey", kind: "journey", species: ["flow", "view"], edge_types: ["composes"] };
const SYSTEM = {
  id: "system",
  title: "System",
  kind: "system",
  species: ["view", "api-endpoint", "data-model"],
  edge_types: ["calls", "displays", "queries"],
};
const storedMaps = bundle.project.metadata.maps ?? [];

/** Exactly what `JourneyMap` renders: the selection, then the collapsed build. */
function renderJourney(definition, scope, project = bundle.project) {
  const selection = resolveJourneySelection({ definition, dataNodes, dataEdges, project, scope, graph: productGraph });
  if (selection.emptyReason !== null) return { selection, graph: { nodes: [], edges: [] } };
  return {
    selection,
    graph: buildJourneyGraph({
      dataNodes: selection.nodes,
      dataEdges,
      nodesById: selection.nodesById,
      composeParentByChild: selection.composeParentByChild,
      explicitRootNode: selection.anchorNode,
      composeClosure: selection.composeClosure,
      expandedFlows: new Set(),
      // DEFAULT_MAP_DISPLAY, spelled out: these assertions are about which
      // nodes a journey selects, and how a card draws its platforms changes
      // none of them.
      display: { images: true, flow_platforms: "rings", view_platforms: "chips" },
      viewApiRelationsByViewId: computeViewApiRelations(dataEdges, selection.nodesById),
    }),
  };
}

// --- Preconditions: the fixture is the shape the bug needs ------------------

const adminNodes = dataNodes.filter((node) => node.metadata?.product === "admin");
assert(
  adminNodes.length === 4 && adminNodes.every((node) => node.species === "view"),
  `precondition: the seed's Admin product is four views and no flows (got ${adminNodes.length})`,
);
assert(
  (bundle.project.metadata.products ?? []).find((p) => p.id === "admin")?.root_node_id === undefined &&
    bundle.project.root_node_id === "V-landing" &&
    nodesById.get("V-landing").metadata?.product === "app",
  "precondition: Admin declares no anchor, and the project's is an APP view — the fall-through the bug rode in on",
);

// --- Under Admin: no `app` node, and an honest reason -----------------------

{
  const admin = scopeOf("admin");
  const { selection, graph } = renderJourney(JOURNEY, admin);

  assert(
    graph.nodes.length === 0 && selection.emptyReason === "no-anchor",
    `THE BUG: under Admin the built-in Journey draws NOTHING and says why (got ${graph.nodes.length} nodes, reason ${selection.emptyReason})`,
  );
  assert(
    selection.anchorId === undefined,
    "…because the anchor chain stopped at the product boundary rather than borrowing V-landing",
  );
  // The membership filter is the *other* half, and it holds on its own: no
  // flow or view of another product survives it. (System-layer orphans do —
  // nothing reaches them, so they are in every named scope by design — but the
  // journey's species filter never looks at them.)
  const selectableJourneySpecies = selection.nodes.filter((node) => ["flow", "view"].includes(node.species));
  assert(
    selectableJourneySpecies.length === 4 &&
      selectableJourneySpecies.every((node) => node.metadata?.product === "admin"),
    `the membership filter alone leaves ONLY Admin's own flows and views selectable (got ${selectableJourneySpecies.length})`,
  );

  // Every journey the project offers, under Admin, contains no `app` node —
  // stated over the rendered graph rather than over the selection, because the
  // renderer is what the reader sees.
  for (const stored of storedMaps) {
    const rendered = renderJourney({ species: ["flow", "view"], edge_types: ["composes"], ...stored }, admin);
    const foreign = rendered.graph.nodes
      .map((node) => nodesById.get(node.id.split("@")[0]))
      .filter((node) => node && node.metadata?.product === "app");
    assert(
      foreign.length === 0,
      `under Admin the stored map "${stored.id}" draws no app node (got ${foreign.length})`,
    );
  }
  const recording = renderJourney({ ...storedMaps.find((m) => m.id === "recording-loop") }, admin);
  assert(
    recording.selection.emptyReason === "anchor-outside-product" &&
      recording.selection.anchorId === "F-record-pebble",
    `an app-anchored stored map under Admin says its anchor is not in this product (got ${recording.selection.emptyReason})`,
  );
}

// --- The degenerate cases are byte-identical to today ------------------------
//
// The regression that matters most. Both are compared against the golden
// `baseParams` build at the top of this file — the pre-products render — by
// JSON identity, not by node count.

const goldenCollapsed = JSON.stringify(buildJourneyGraph({ ...baseParams, expandedFlows: new Set() }));

for (const [label, scope, project] of [
  ["All products", scopeOf(null), bundle.project],
  ["a project declaring no products", scopeOf(null, { ...bundle.project, metadata: { ...bundle.project.metadata, products: undefined } }), { ...bundle.project, metadata: { ...bundle.project.metadata, products: undefined } }],
]) {
  const { selection, graph } = renderJourney(JOURNEY, scope, project);
  assert(selection.emptyReason === null, `${label}: no empty state — the journey still renders`);
  assert(
    selection.nodes === dataNodes,
    `${label}: the selection is the caller's OWN array, not a filtered copy — nothing was restricted`,
  );
  assert(
    JSON.stringify(buildJourneyGraph({ ...baseParams, explicitRootNode: selection.anchorNode, composeClosure: selection.composeClosure, expandedFlows: new Set() })) === goldenCollapsed,
    `${label}: byte-identical to the pre-products golden render`,
  );
}

// --- The card can never advertise a count the map does not draw --------------
//
// Every built-in and every stored map, under every scope. This is the assertion
// the pre-existing count bug failed under *all* of them: the built-in Journey
// carries no `root_node_id`, so `computeMapSubgraph` skipped its BFS and
// counted all 68 flows and views against a canvas of 22; `recording-loop` does
// carry one, and the algorithm's undirected BFS walked up out of the flow and
// back down through the whole product — 64 against a canvas of 1.

const allDefinitions = [JOURNEY, SYSTEM, ...storedMaps.map((m) => ({ species: ["flow", "view"], edge_types: ["composes"], ...m }))];

for (const [label, productId] of [["All products", null], ["Admin", "admin"], ["Pebbles", "app"]]) {
  const scope = scopeOf(productId);
  for (const definition of allDefinitions) {
    if (definition.kind !== "journey") continue;
    const { graph } = renderJourney(definition, scope);
    const counts = computeMapCounts(definition, {
      dataNodes,
      dataEdges,
      project: bundle.project,
      scope,
      graph: productGraph,
    });
    assert(
      counts.nodes === graph.nodes.length && counts.edges === graph.edges.length,
      `${label} / ${definition.id}: the card's count IS the canvas's (${counts.nodes}/${counts.edges} vs ${graph.nodes.length}/${graph.edges.length})`,
    );
  }
}

// The numbers themselves, so a future refactor cannot make the equality above
// true by making both sides wrong together.
assert(
  computeMapCounts(JOURNEY, { dataNodes, dataEdges, project: bundle.project, scope: scopeOf(null), graph: productGraph })
    .nodes === 22,
  "…and under All products that count is 22, the golden canvas figure — not the 68 the subgraph algorithm returned",
);
assert(
  computeMapCounts(
    { species: ["flow", "view"], edge_types: ["composes"], ...storedMaps.find((m) => m.id === "recording-loop") },
    { dataNodes, dataEdges, project: bundle.project, scope: scopeOf(null), graph: productGraph },
  ).nodes === 1,
  "…and the flow-anchored stored map counts 1 collapsed card, not the 64 an undirected BFS wandered into",
);

// System keeps `computeMapSubgraph`: it is a direct projection render, and this
// change must not have moved it.
assert(
  computeMapCounts(SYSTEM, { dataNodes, dataEdges, project: bundle.project, scope: scopeOf(null), graph: productGraph })
    .nodes === 137,
  "the System map's count is untouched — 137 nodes under All products",
);

// --- The severity badge is drawn by both map builders, or by neither ---------
//
// `findingSummary` is what `ViewNode`, `FlowNode` and `SystemLayerNode` read to
// draw a badge, and each builder assembles its own node data. Journey stamped it
// and System did not, which on screen reads as a bug in the badge rather than as
// a difference between two maps.
{
  const pilot = JSON.parse(
    fs.readFileSync(path.join(ROOT, "tests", "fixtures", "quality", "pilot-2026-08.json"), "utf8"),
  ).section;
  const nodeFindings = buildNodeFindingIndex(pilot);

  // The pilot audited Pebbles, so its `node_ids` and this seed overlap. Only the
  // overlap can be asserted on, and it has to be non-empty for the rest of this
  // block to mean anything.
  const audited = dataNodes.filter((node) => nodeFindings.has(node.id));
  assert(audited.length === 6, `the pilot's findings name 6 seed nodes (got ${audited.length})`);

  const scope = scopeOf(null);
  const display = { images: true, flow_platforms: "rings", view_platforms: "chips" };
  const selection = resolveJourneySelection({
    definition: JOURNEY, dataNodes, dataEdges, project: bundle.project, scope, graph: productGraph,
  });
  const journeyGraph = buildJourneyGraph({
    dataNodes: selection.nodes,
    dataEdges,
    nodesById: selection.nodesById,
    composeParentByChild: selection.composeParentByChild,
    explicitRootNode: selection.anchorNode,
    composeClosure: selection.composeClosure,
    // Expanded, so the duplication the key rule is written against actually
    // happens: one data node drawn under several generated visual ids.
    expandedFlows: new Set([firstTopLevelFlowId]),
    display,
    viewApiRelationsByViewId: computeViewApiRelations(dataEdges, selection.nodesById),
    nodeFindings,
  });
  const systemGraph = buildSystemGraph(
    SYSTEM, dataNodes, dataEdges, {}, display, { scope, graph: productGraph }, nodeFindings,
  );

  // Every card on either canvas, checked against the index by the DATA id it was
  // drawn from — `getBaseNodeId` strips the visual suffix playlist expansion
  // adds, so a node drawn three times is checked three times.
  const mismatches = [];
  const badged = new Set();
  for (const [label, graph, dataIdOf] of [
    ["Journey", journeyGraph, (id) => getBaseNodeId(id)],
    ["System", systemGraph, (id) => id],
  ]) {
    for (const node of graph.nodes) {
      const dataId = dataIdOf(node.id);
      const expected = nodeFindings.get(dataId);
      if (node.data.findingSummary !== expected) mismatches.push(`${label}/${node.id}`);
      if (expected !== undefined) badged.add(`${label}/${dataId}`);
    }
  }

  assert(mismatches.length === 0, `every card on both maps carries its own node's summary (${mismatches.join(", ")})`);
  assert(badged.size > 0, `badges are actually drawn — ${[...badged].sort().join(", ")}`);
  assert(
    [...badged].some((entry) => entry.startsWith("Journey/")) &&
      [...badged].some((entry) => entry.startsWith("System/")),
    "…on BOTH maps, which is the parity this block exists for",
  );

  // The duplication rule itself: the expanded flow draws copies, and a copy is
  // the same node, so it wears the same badge object.
  const copies = journeyGraph.nodes.filter((node) => node.id !== getBaseNodeId(node.id));
  assert(copies.length > 0, `the expanded flow drew ${copies.length} duplicated cards`);

  // And no index means no badge anywhere — what every project without an audit
  // renders, on both maps.
  const noIndex = buildSystemGraph(SYSTEM, dataNodes, dataEdges, {}, display, { scope, graph: productGraph });
  assert(
    noIndex.nodes.every((node) => node.data.findingSummary === undefined),
    "an unaudited project draws no badge on the System map",
  );
}

// --- Branch arms never share a card (spec 2026-10-08 § Visual ids) ----------
// The self-map's routing flow references the same flows at index 0 of two
// arms; each arm draws its own card, so the junction labels never pile up.
{
  const selfMap = JSON.parse(fs.readFileSync(path.join(ROOT, "seed", "arkaik-self-map.json"), "utf8"));
  const smNodesById = new Map(selfMap.nodes.map((node) => [node.id, node]));
  const smChildren = new Map();
  const smParent = new Map();
  for (const edge of selfMap.edges) {
    if (edge.edge_type !== "composes") continue;
    smChildren.set(edge.source_id, [...(smChildren.get(edge.source_id) ?? []), edge.target_id]);
    if (!smParent.has(edge.target_id)) smParent.set(edge.target_id, edge.source_id);
  }
  const smRoot = smNodesById.get(selfMap.project.root_node_id);
  const smClosure = computeComposeClosure(smRoot, smChildren, smNodesById);
  const graph = buildJourneyGraph({
    dataNodes: selfMap.nodes,
    dataEdges: selfMap.edges,
    nodesById: smNodesById,
    composeParentByChild: smParent,
    explicitRootNode: smRoot,
    composeClosure: smClosure,
    expandedFlows: new Set(["F-projects-routing"]),
    display: { images: true, flow_platforms: "rings", view_platforms: "chips" },
    viewApiRelationsByViewId: computeViewApiRelations(selfMap.edges, smNodesById),
  });
  const createCards = graph.nodes.filter((node) => getBaseNodeId(node.id) === "F-create-project");
  assert(createCards.length === 2, `F-create-project is drawn once per arm (got ${createCards.length})`);
  const incoming = graph.edges.filter((edge) => edge.type === "compose" && getBaseNodeId(edge.target) === "F-create-project");
  assert(
    incoming.length === 2 && new Set(incoming.map((edge) => edge.target)).size === 2,
    "each arm's card has exactly one incoming compose edge",
  );
}

// --- The builder returns the structure it walked (spec § Structure) --------
{
  const graph = buildJourneyGraph({ ...baseParams, expandedFlows: new Set([firstTopLevelFlowId]) });
  assert(Array.isArray(graph.roots) && graph.roots.length === 1, "an anchored journey has one root block");
  const root = graph.roots[0];
  assert(root.kind === "node" && root.id === explicitRootNode.id, "the root block is the anchor's card");

  const flat = [];
  const walk = (block) => {
    if (block.kind === "sequence") { block.items.forEach(walk); return; }
    flat.push(block.id);
    (block.kind === "node" ? block.children : block.arms).forEach(walk);
  };
  graph.roots.forEach(walk);
  const drawn = new Set(graph.nodes.map((node) => node.id));
  assert(flat.length === graph.nodes.length && flat.every((id) => drawn.has(id)), "every drawn card appears exactly once in the tree");

  const find = (block, id) => {
    if (block.kind !== "sequence" && block.id === id) return block;
    for (const child of block.kind === "sequence" ? block.items : block.kind === "node" ? block.children : block.arms) {
      const hit = find(child, id);
      if (hit) return hit;
    }
    return null;
  };
  const expanded = find(root, firstTopLevelFlowId);
  assert(
    expanded && expanded.children.length === 1 && expanded.children[0].kind === "sequence" && expanded.children[0].items.length === 3,
    "an expanded flow's one child is its playlist as a sequence of 3 cards",
  );
  const collapsed = find(root, "F-manage-collections");
  assert(collapsed && collapsed.children.length === 0, "a collapsed flow is a leaf");

  const branchy = buildJourneyGraph({ ...baseParams, expandedFlows: new Set(["F-manage-collections"]) });
  const branch = find(branchy.roots[0], "branch-root:F-manage-collections:1");
  assert(
    branch && branch.kind === "branch" && branch.arms.length === 4 && branch.arms.every((arm) => arm.kind === "sequence" && arm.items.length === 1),
    "a junction is a branch block with one sequence per case, in authored order",
  );
}

// --- The fold handle's count (spec § Flow card) -----------------------------
{
  const graph = buildJourneyGraph({ ...baseParams, expandedFlows: new Set() });
  const flow = graph.nodes.find((node) => node.id === "F-record-pebble");
  assert(flow?.data.playlistCount === 3, `a flow card knows how many distinct nodes its playlist references (got ${flow?.data.playlistCount})`);
  assert(
    graph.nodes.filter((node) => node.type === "flow" && node.data.renderVariant !== "branch").every((node) => typeof node.data.playlistCount === "number"),
    "every flow card carries the count, 0 for an empty playlist",
  );
}

// --- A card's cover is one answer: shotUrl (screen formats) ------------------
//
// `coverShotOf` is computed once, in the builder; the card and the height
// estimate read only `data.shotUrl`, so they cannot disagree about whether an
// image is there.
{
  const GAME = { id: "jeu", title: "Jeu", platforms: ["web"], web_formats: ["mobile", "desktop"] };
  const MULTI = { id: "multi", title: "Multi", platforms: ["web", "ios"], web_formats: ["mobile", "desktop"] };
  const formatProject = { ...bundle.project, metadata: { ...bundle.project.metadata, products: [GAME, MULTI] } };
  const view = (id, product, platforms, metadata = {}) => ({
    id, project_id: "p", species: "view", title: id, status: "live", platforms, metadata: { product, ...metadata },
  });
  const cover = (node, scope) => {
    const byId = new Map([[node.id, node]]);
    const graph = buildJourneyGraph({
      dataNodes: [node],
      dataEdges: [],
      nodesById: byId,
      composeParentByChild: new Map(),
      explicitRootNode: node,
      composeClosure: computeComposeClosure(node, new Map(), byId),
      expandedFlows: new Set(),
      display: { images: true, flow_platforms: "bars", view_platforms: "chips" },
      viewApiRelationsByViewId: new Map(),
      scope: scope ?? null,
    });
    const card = graph.nodes.find((candidate) => candidate.id === node.id);
    return { card, height: estimateJourneyCardSize(card).height };
  };
  const gameScope = resolveProductScope({ project: formatProject }, "jeu");
  const D = "https://shots.example/d.png";
  const M = "https://shots.example/m.png";

  const bare = cover(view("V-bare", "jeu", ["web"]), gameScope);
  const onlyDesktop = cover(view("V-d", "jeu", ["web"], { webFormatScreenshots: { desktop: D } }), gameScope);
  assert(onlyDesktop.card.data.shotUrl === D, "a view whose only shot is a web format shot gets it as shotUrl");
  assert(bare.card.data.shotUrl === undefined, "a view with no shot has no shotUrl");
  assert(
    onlyDesktop.height - bare.height === 12 + 112,
    `…and its estimated height includes the 112px image and its gap (got +${onlyDesktop.height - bare.height})`,
  );
  assert(
    !("platformScreenshots" in onlyDesktop.card.data) && !("platformScreenshots" in bare.card.data),
    "the card no longer carries the raw platformScreenshots map — shotUrl is the one field it reads",
  );

  const both = cover(view("V-both", "jeu", ["web"], { webFormatScreenshots: { desktop: D, mobile: M } }), gameScope);
  assert(both.card.data.shotUrl === M, "mobile stands for the view before desktop");

  const multi = resolveProductScope({ project: formatProject }, "multi");
  const shotsOf = { platformScreenshots: { ios: "https://shots.example/i.png" }, webFormatScreenshots: { desktop: D } };
  const webFirst = cover(view("V-m", "multi", ["web", "ios"], shotsOf), multi);
  assert(webFirst.card.data.shotUrl === D, "declared ['web','ios']: web expands in place, so its desktop format comes before iOS");
  const iosFirst = cover(view("V-i", "multi", ["ios", "web"], shotsOf), multi);
  assert(iosFirst.card.data.shotUrl === "https://shots.example/i.png", "declared ['ios','web']: the cover follows the view's own platform order, so iOS comes first");

  const unfiled = cover(view("V-u", "jeu", ["web"], { platformScreenshots: { web: "https://shots.example/u.png" } }), gameScope);
  assert(
    unfiled.card.data.shotUrl === "https://shots.example/u.png",
    "an unfiled web shot still stands for the view once no expected slot has one",
  );

  const unscoped = cover(view("V-n", "jeu", ["web"], { webFormatScreenshots: { desktop: D } }));
  assert(unscoped.card.data.shotUrl === D, "a build with no scope still finds a stored format shot");

  const hostile = cover(view("V-h", "jeu", ["web"], { webFormatScreenshots: "nope", platformScreenshots: ["x"] }), gameScope);
  assert(hostile.card.data.shotUrl === undefined && hostile.height === bare.height, "malformed shot metadata degrades to no shot");

  const covered = estimateJourneyCardSize({
    type: "view",
    data: { platforms: ["web"], display: { images: true, view_platforms: "chips" }, coverUrl: "https://shots.example/c.png" },
  });
  assert(covered.height === onlyDesktop.height, "a cover_url alone reserves the same image as a shot does");
}

fs.rmSync(BUILD_DIR, { recursive: true, force: true });

if (failures > 0) {
  console.log(`\n${failures} journey-graph test(s) failed.`);
  process.exit(1);
}
console.log("\nAll journey-graph tests passed.");
