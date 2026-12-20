#!/usr/bin/env node

/**
 * Overview projections (lib/utils/coverage.ts) — hand fixtures for the edge
 * cases, then seed goldens: every number the dashboard shows for Pebbles is
 * pinned here, so a drifting projection fails CI before it lies on screen.
 */

const fs = require("fs");
const path = require("path");
const { loadCoverage, BUILD_DIR } = require("./load-coverage");

const {
  computeInventory,
  computeProductRollup,
  computeReleasePulse,
  computeDeliverySnapshot,
  computeUnreachableFromRoot,
  computeHealthIndicators,
  resolveProductScope,
  computeDeliveryItems,
  groupItemsByStatus,
  getCountedStatuses,
  buildProductUsageIndex,
  computeReleaseEventCounts,
} = loadCoverage();

let failures = 0;
function assert(cond, message) {
  if (cond) console.log(`PASS: ${message}`);
  else {
    failures++;
    console.log(`FAIL: ${message}`);
  }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// =========================== Hand fixtures ===================================

// --- Inventory: all species always present, config order, zero-safe ---------
const emptyInventory = computeInventory([], [], 0);
assert(
  eq(emptyInventory.species.map((s) => s.species), ["flow", "view", "data-model", "api-endpoint", "acceptance", "decision", "stake", "option"]),
  "inventory lists every species in config order even when empty",
);
assert(
  emptyInventory.nodeCount === 0 && emptyInventory.edgeCount === 0 && emptyInventory.journalEventCount === 0,
  "empty inventory counts are zero",
);

const smallInventory = computeInventory(
  [
    { species: "view", status: "live" },
    { species: "view", status: "development" },
    { species: "flow", status: "development" },
  ],
  [{ id: "e1" }],
  0,
);
assert(
  eq(smallInventory.species.find((s) => s.species === "view").byStatus, { live: 1, development: 1 }),
  "inventory tallies node-level statuses per species",
);
assert(
  smallInventory.species.find((s) => s.species === "data-model").total === 0,
  "species with no nodes stay listed at zero",
);

// --- Product rollup: views only, override wins, uncounted statuses excluded --
const rollup = computeProductRollup(
  [
    {
      species: "view",
      status: "development",
      platforms: ["web", "ios"],
      metadata: { platformStatuses: { ios: "live" } },
    },
    { species: "api-endpoint", status: "live", platforms: ["web"] }, // not a view — ignored
    { species: "view", status: "idea", platforms: ["web"] }, // idea is uncounted
    { species: "flow", status: "development", platforms: ["web"] }, // rollup, not deliverable
  ],
  [], // no covers edges → views fall back to stored statuses
);
assert(eq(rollup.totals, { web: 1, ios: 1 }), `rollup counts views only (totals ${JSON.stringify(rollup.totals)})`);
assert(
  eq(rollup.counts, { web: { development: 1 }, ios: { live: 1 } }),
  "platformStatuses override wins per platform; uncounted statuses excluded",
);

// --- Release pulse: ordering, re-tag dedupe, boundary exclusion, empty -------
const pulseJournal = [
  // Stored shuffled on purpose — consumers must order. 0.1.0 is tagged twice:
  // the later marker (01E) must win wholesale (ts, platform, missing notes).
  { id: "01D", ts: "2026-01-04T00:00:00Z", type: "release.tagged", version: "0.2.0" },
  { id: "01B", ts: "2026-01-02T00:00:00Z", type: "node.created", node_id: "V-a", title: "A", species: "view" },
  { id: "01A", ts: "2026-01-01T00:00:00Z", type: "release.tagged", version: "0.1.0", notes: "first" },
  { id: "01C", ts: "2026-01-03T00:00:00Z", type: "node.status_changed", node_id: "V-a", from: "idea", to: "live" },
  { id: "01E", ts: "2026-01-05T00:00:00Z", type: "release.tagged", version: "0.1.0", platform: "ios" },
];
const pulse = computeReleasePulse(pulseJournal);
assert(
  eq(pulse.map((entry) => entry.version), ["0.1.0", "0.2.0"]),
  `pulse is newest-first by each version's LATEST marker (${pulse.map((e) => e.version).join(", ")})`,
);
assert(
  pulse[0].eventId === "01E" && pulse[0].platform === "ios" && pulse[0].notes === undefined,
  "a re-tagged version resolves to its latest marker wholesale (old notes gone)",
);
assert(
  pulse[0].eventCount === 0,
  `re-tag window is bounded by the preceding marker — computeChangelog's own rule (got ${pulse[0].eventCount})`,
);
assert(pulse[1].eventCount === 2, `0.2.0 spans the two events strictly between markers (got ${pulse[1].eventCount})`);
assert(eq(computeReleasePulse([]), []), "empty journal yields an empty pulse");

// --- Release pulse off the aggregate (#429) ------------------------------------
// The Overview hands over only the markers plus the counts the journal
// aggregate answered; the pulse must be the one the whole journal gives.
const markersOnly = pulseJournal.filter((event) => event.type === "release.tagged");
const aggregatePulse = computeReleasePulse(markersOnly, {
  eventCounts: [
    { version: "0.2.0", eventCount: 2 },
    { version: "0.1.0", eventCount: 0 },
  ],
});
assert(eq(aggregatePulse, pulse), "markers + aggregate counts give the same pulse as the whole journal");
const partialPulse = computeReleasePulse(markersOnly, { eventCounts: [{ version: "0.2.0", eventCount: 2 }] });
assert(
  partialPulse.find((entry) => entry.version === "0.1.0").eventCount === undefined &&
    partialPulse.find((entry) => entry.version === "0.2.0").eventCount === 2,
  "a release the aggregate does not know yet has no count — never a wrong zero",
);

// --- Delivery snapshot: board defaults ---------------------------------------
const snapshotFixture = computeDeliverySnapshot([
  { id: "V-1", project_id: "p", species: "view", title: "One", status: "development", platforms: ["web", "ios"] },
  { id: "V-2", project_id: "p", species: "view", title: "Two", status: "live", platforms: ["web"] },
  { id: "A-1", project_id: "p", species: "api-endpoint", title: "Api", status: "live", platforms: ["web"] }, // default species = views only
]);
assert(snapshotFixture.totalItems === 3, `snapshot counts (node × platform) items for views (got ${snapshotFixture.totalItems})`);
assert(
  eq(
    snapshotFixture.statuses.filter((s) => s.count > 0),
    [
      { status: "development", count: 2 },
      { status: "live", count: 1 },
    ],
  ),
  "snapshot buckets by per-platform status in column order",
);

// --- Unreachable-from-root: posture + directedness ---------------------------
const reachNodes = [
  { id: "V-root", species: "view" },
  { id: "V-child", species: "view" },
  { id: "F-parentless", species: "flow" },
  { id: "DM-x", species: "data-model" },
];
const reachEdges = [
  { source_id: "V-root", target_id: "V-child", edge_type: "composes" },
  { source_id: "F-parentless", target_id: "V-child", edge_type: "composes" }, // composes INTO the reachable set
  { source_id: "V-root", target_id: "DM-x", edge_type: "displays" }, // non-composes never traversed
];
assert(eq(computeUnreachableFromRoot(reachNodes, reachEdges, undefined), []), "no root → empty, never an error");
assert(eq(computeUnreachableFromRoot(reachNodes, reachEdges, "V-ghost"), []), "unresolvable root → empty");
assert(
  eq(computeUnreachableFromRoot(reachNodes, reachEdges, "V-root"), ["F-parentless"]),
  "traversal is directed — a flow composing into reachable views is still orphaned",
);

// --- Health indicators: order, closing, denominators --------------------------
const healthNodes = [
  { id: "V-root", project_id: "p", species: "view", title: "Root", description: "has one", status: "live", platforms: ["web"] },
  { id: "V-bare", project_id: "p", species: "view", title: "Bare", status: "idea", platforms: [] },
  { id: "DM-loose", project_id: "p", species: "data-model", title: "Loose", description: " ", status: "idea", platforms: [] },
];
const healthEdges = [{ id: "e1", project_id: "p", source_id: "V-root", target_id: "V-bare", edge_type: "composes" }];
const healthEvents = [
  { id: "01A", ts: "2026-01-01T00:00:00Z", type: "idea.proposed", title: "Open idea" },
  { id: "01B", ts: "2026-01-02T00:00:00Z", type: "idea.proposed", title: "Closed idea", node_id: "V-bare" },
  { id: "01C", ts: "2026-01-03T00:00:00Z", type: "request.filed", title: "Open request", node_id: "V-nonexistent" },
];
const health = computeHealthIndicators(healthNodes, healthEdges, healthEvents, { rootNodeId: "V-root" });
assert(
  eq(
    health.map((indicator) => indicator.id),
    ["unreachable-from-root", "views-without-screenshot", "nodes-without-description", "disconnected-nodes", "open-backlog"],
  ),
  "health indicators come in fixed order",
);
const byId = new Map(health.map((indicator) => [indicator.id, indicator]));
assert(
  byId.get("views-without-screenshot").count === 2 && byId.get("views-without-screenshot").total === 2,
  "screenshot indicator counts views without any screenshot value",
);
// A format shot is a screenshot: any filled slot counts. Missing formats are the Screens map's job.
const shotNodes = [
  { id: "V-desktop-only", project_id: "p", species: "view", title: "D", status: "live", platforms: ["web"], metadata: { webFormatScreenshots: { desktop: "https://shots.example/d.png" } } },
  { id: "V-platform", project_id: "p", species: "view", title: "P", status: "live", platforms: ["web"], metadata: { platformScreenshots: { web: "https://shots.example/p.png" } } },
  { id: "V-empty-format", project_id: "p", species: "view", title: "E", status: "live", platforms: ["web"], metadata: { webFormatScreenshots: { mobile: "" } } },
  { id: "V-malformed", project_id: "p", species: "view", title: "M", status: "live", platforms: ["web"], metadata: { webFormatScreenshots: "nope", platformScreenshots: null } },
];
assert(
  eq(
    computeHealthIndicators(shotNodes, [], []).find((indicator) => indicator.id === "views-without-screenshot").nodeIds,
    ["V-empty-format", "V-malformed"],
  ),
  "a view whose only shot is a web format shot has a screenshot; an empty or malformed map is no shot",
);
// A value under a key that is no slot (an unknown platform or format) is not a screenshot.
const unknownKeyNodes = [
  { id: "V-tv", project_id: "p", species: "view", title: "T", status: "live", platforms: ["web"], metadata: { platformScreenshots: { tvos: "https://shots.example/t.png" } } },
  { id: "V-tablet", project_id: "p", species: "view", title: "B", status: "live", platforms: ["web"], metadata: { webFormatScreenshots: { tablet: "https://shots.example/b.png" } } },
  { id: "V-known", project_id: "p", species: "view", title: "K", status: "live", platforms: ["web"], metadata: { platformScreenshots: { tvos: "https://shots.example/t.png", ios: "https://shots.example/i.png" } } },
];
assert(
  eq(
    computeHealthIndicators(unknownKeyNodes, [], []).find((indicator) => indicator.id === "views-without-screenshot").nodeIds,
    ["V-tablet", "V-tv"],
  ),
  "a shot stored under an unknown platform or format key does not count; a known slot beside it still does",
);
assert(
  eq(byId.get("nodes-without-description").nodeIds, ["DM-loose", "V-bare"]),
  "whitespace-only descriptions count as missing; ids sorted",
);
assert(eq(byId.get("disconnected-nodes").nodeIds, ["DM-loose"]), "edge-less nodes are disconnected");
assert(
  byId.get("open-backlog").count === 2 && byId.get("open-backlog").nodeIds === undefined,
  "backlog items linked to existing nodes are closed; no nodeIds on the backlog indicator",
);

// A signal qualified into a stake is closed: by stake_ids, or by the stake's evidence.
{
  const stakeNodes = [
    ...healthNodes,
    { id: "STK-slow", project_id: "p", species: "stake", title: "Slow", status: "idea", platforms: [], metadata: { stake_species: "friction", evidence: [{ event_id: "01E" }] } },
  ];
  const stakeEvents = [
    ...healthEvents,
    { id: "01D", ts: "2026-01-04T00:00:00Z", type: "request.filed", title: "Names a stake", stake_ids: ["STK-slow"] },
    { id: "01E", ts: "2026-01-05T00:00:00Z", type: "request.filed", title: "Cited by a stake" },
    { id: "01F", ts: "2026-01-06T00:00:00Z", type: "request.filed", title: "Still open" },
  ];
  const withStakes = new Map(
    computeHealthIndicators(stakeNodes, healthEdges, stakeEvents, { rootNodeId: "V-root" }).map((indicator) => [indicator.id, indicator]),
  );
  assert(withStakes.get("open-backlog").count === 3, "signals closed by stake_ids or by stake evidence leave the open backlog count");
}

// ============================ Seed goldens =====================================

const ROOT = path.join(__dirname, "..", "..");
const bundle = JSON.parse(fs.readFileSync(path.join(ROOT, "seed", "pebbles.json"), "utf8"));
const nodesById = new Map(bundle.nodes.map((node) => [node.id, node]));

const inventory = computeInventory(bundle.nodes, bundle.edges, bundle.journal.length);
assert(
  inventory.nodeCount === 154 && inventory.edgeCount === 285 && inventory.journalEventCount === 187,
  `seed census 154/285/187 (got ${inventory.nodeCount}/${inventory.edgeCount}/${inventory.journalEventCount})`,
);
assert(
  eq(
    inventory.species.map((entry) => [entry.species, entry.total]),
    [["flow", 10], ["view", 58], ["data-model", 30], ["api-endpoint", 49], ["acceptance", 3], ["decision", 2], ["stake", 1], ["option", 1]],
  ),
  "seed species totals flow 10 / view 58 / data-model 30 / api-endpoint 49 / acceptance 3 / decision 2 / stake 1 / option 1 (pebbles carries a worked decision example: supersedes/generates/impacts, one stake anchored by concerns, and one option addressing it)",
);

const seedRollup = computeProductRollup(bundle.nodes, bundle.edges);
assert(eq(seedRollup.totals, { web: 31, ios: 31, android: 18 }), `seed rollup totals web 31 / ios 31 / android 18 (got ${JSON.stringify(seedRollup.totals)})`);
assert(
  eq(seedRollup.counts, {
    web: { development: 25, live: 5, backlog: 1 },
    ios: { development: 25, live: 6 },
    android: { development: 13, live: 5 },
  }),
  "seed rollup counts: V-pebble-detail's effective web status is backlog — the weakest of its two covering acceptances (AC-pebble-draw-in-animation, AC-emotion-palette-on-read), both stored backlog on web",
);

const seedPulse = computeReleasePulse(bundle.journal, { nodesById });
assert(
  eq(
    computeReleasePulse(
      bundle.journal.filter((event) => event.type === "release.tagged"),
      { nodesById, eventCounts: computeReleaseEventCounts(bundle.journal, { nodesById }) },
    ),
    seedPulse,
  ),
  "on the real seed, markers + the aggregate's counts reproduce the whole-journal pulse",
);
assert(
  eq(
    seedPulse.map((entry) => [entry.version, entry.platform ?? null, entry.eventCount]),
    [["0.4.0", "ios", 6], ["0.3.0", null, 6], ["0.2.0", null, 151]],
  ),
  `seed pulse [0.4.0 ios 6, 0.3.0 — 6, 0.2.0 — 151] (got ${JSON.stringify(seedPulse.map((e) => [e.version, e.platform ?? null, e.eventCount]))})`,
);

const seedSnapshot = computeDeliverySnapshot(bundle.nodes);
assert(
  eq(
    seedSnapshot.statuses.filter((entry) => entry.count > 0),
    [
      { status: "development", count: 62 },
      { status: "live", count: 16 },
    ],
  ) && seedSnapshot.totalItems === 78,
  `seed snapshot development 62 / live 16 / total 78 (got ${JSON.stringify(seedSnapshot.statuses.filter((e) => e.count > 0))}, total ${seedSnapshot.totalItems})`,
);

const seedHealth = computeHealthIndicators(bundle.nodes, bundle.edges, bundle.journal, {
  rootNodeId: bundle.project.root_node_id,
});
const seedById = new Map(seedHealth.map((indicator) => [indicator.id, indicator]));
assert(
  eq(seedById.get("unreachable-from-root").nodeIds, [
    "F-legal-consent",
    "F-swap-glyph",
    "V-admin-analytics",
    "V-admin-domains",
    "V-admin-glyph-moderation",
    "V-admin-glyph-upload",
    "V-docs-index",
    "V-docs-slug",
  ]) && seedById.get("unreachable-from-root").total === 68,
  `seed orphans: the 8 pinned ids out of 68 flows+views (got ${JSON.stringify(seedById.get("unreachable-from-root").nodeIds)})`,
);
assert(
  seedById.get("views-without-screenshot").count === 58 && seedById.get("views-without-screenshot").total === 58,
  "seed ships no screenshots: 58/58 views flagged",
);
assert(
  seedById.get("nodes-without-description").count === 0 && seedById.get("nodes-without-description").total === 154,
  "every seed node carries a description: 0/154",
);
assert(eq(seedById.get("disconnected-nodes").nodeIds, ["DM-bounce"]), "DM-bounce is the seed's one disconnected node");
assert(seedById.get("open-backlog").count === 3, `seed backlog has 3 open items (got ${seedById.get("open-backlog").count})`);

// Determinism: same inputs, same output.
assert(
  eq(seedHealth, computeHealthIndicators(bundle.nodes, bundle.edges, bundle.journal, { rootNodeId: bundle.project.root_node_id })),
  "health projection is deterministic",
);

// ================== The Overview under a product scope =========================
//
// The Overview summarises the Delivery board and the platform gauges, so a
// scope it applied differently would be a second answer to the same question.
// Fixture: two products, and the RFC's headline complaint stated as data — a
// web-only Admin whose view nonetheless declares three platforms (a *warning*
// in validateBundle, not an error, so the projections must survive it).

const scopeBundle = {
  project: {
    id: "P",
    title: "P",
    metadata: {
      products: [
        { id: "app", title: "End-user app", platforms: ["web", "ios", "android"] },
        { id: "admin", title: "Admin", platforms: ["web"] },
      ],
    },
  },
};

const viewApp = {
  id: "V-app", project_id: "p", species: "view", title: "App home", status: "development",
  platforms: ["web", "ios", "android"], metadata: { product: "app" },
};
const viewAdmin = {
  id: "V-admin", project_id: "p", species: "view", title: "Admin console", status: "development",
  platforms: ["web", "ios", "android"], metadata: { product: "admin" },
};
const accApp = {
  id: "AC-app", project_id: "p", species: "acceptance", title: "App promise", status: "live",
  platforms: ["web", "ios", "android"],
};
const accAdmin = {
  id: "AC-admin", project_id: "p", species: "acceptance", title: "Admin promise", status: "development",
  platforms: ["web", "android"],
};
const scopeNodes = [viewApp, viewAdmin, accApp, accAdmin];
const scopeEdges = [
  { id: "e1", project_id: "p", source_id: "AC-app", target_id: "V-app", edge_type: "covers" },
  { id: "e2", project_id: "p", source_id: "AC-admin", target_id: "V-admin", edge_type: "covers" },
];
const scopeGraph = {
  edges: scopeEdges,
  nodesById: new Map(scopeNodes.map((node) => [node.id, node])),
  usageIndex: buildProductUsageIndex(scopeNodes, scopeEdges),
};

const allScope = resolveProductScope(scopeBundle, null);
const adminScope = resolveProductScope(scopeBundle, "admin");

// --- Platform gauges: the rollup drops out-of-scope views and clips platforms --

const bareRollup = computeProductRollup(scopeNodes, scopeEdges);
assert(
  eq(bareRollup.totals, { web: 2, ios: 1, android: 2 }),
  `precondition: unscoped, the admin view pads android (got ${JSON.stringify(bareRollup.totals)})`,
);

const allRollup = computeProductRollup(scopeNodes, scopeEdges, undefined, { scope: allScope, graph: scopeGraph });
assert(
  eq(allRollup.totals, { web: 2, ios: 1, android: 1 }),
  `THE FIX: under All products a web-only product's view contributes web alone (got ${JSON.stringify(allRollup.totals)})`,
);

const adminRollup = computeProductRollup(scopeNodes, scopeEdges, undefined, { scope: adminScope, graph: scopeGraph });
assert(
  eq(adminRollup.totals, { web: 1 }) && eq(adminRollup.counts, { web: { development: 1 } }),
  `the admin scope rolls up the admin view only, on web only (got ${JSON.stringify(adminRollup.counts)})`,
);
assert(
  eq(
    computeProductRollup([viewAdmin], scopeEdges, undefined, { scope: adminScope, graph: scopeGraph }).counts,
    { web: { development: 1 } },
  ),
  "clipping the view's platforms does not cost it the covering acceptance its effective status comes from",
);

// --- Delivery snapshot: the board's own items, scoped identically --------------

const snapshotFor = (scope) => computeDeliverySnapshot(scopeNodes, undefined, undefined, { scope, graph: scopeGraph });
const boardFor = (scope) => {
  const columns = getCountedStatuses();
  const grouped = groupItemsByStatus(computeDeliveryItems(scopeNodes, ["view"], { scope, graph: scopeGraph }), columns);
  return columns.map((status) => ({ status, count: grouped.get(status)?.length ?? 0 }));
};

assert(
  eq(snapshotFor(allScope).statuses, boardFor(allScope)) && eq(snapshotFor(adminScope).statuses, boardFor(adminScope)),
  "a scoped snapshot is the scoped board's own columns, under both scopes",
);
assert(
  computeDeliverySnapshot(scopeNodes).totalItems === 6 && snapshotFor(allScope).totalItems === 4,
  `All products drops the admin view's iOS and Android items (6 unscoped, got ${snapshotFor(allScope).totalItems})`,
);
assert(
  snapshotFor(adminScope).totalItems === 1,
  `the admin scope leaves one (view x platform) item (got ${snapshotFor(adminScope).totalItems})`,
);

// --- The degenerate case: no products declared, byte-identical to today --------
//
// Asserted over the real seed rather than a fixture, because the seed is what
// every existing golden above is pinned to: if a scope carrying no products
// moved any of these numbers, it would have moved them for every user.

const noProductScope = resolveProductScope({ project: { id: "Q", title: "Q", metadata: {} } }, null);
const seedGraph = {
  edges: bundle.edges,
  nodesById,
  usageIndex: buildProductUsageIndex(bundle.nodes, bundle.edges),
};

assert(
  eq(
    computeProductRollup(bundle.nodes, bundle.edges, undefined, { scope: noProductScope, graph: seedGraph }),
    seedRollup,
  ),
  "a project declaring no products rolls up byte-identically to today, over the seed",
);
assert(
  eq(
    computeDeliverySnapshot(bundle.nodes, undefined, undefined, { scope: noProductScope, graph: seedGraph }),
    seedSnapshot,
  ),
  "a project declaring no products snapshots byte-identically to today, over the seed",
);
assert(
  eq(computeProductRollup(bundle.nodes, bundle.edges, undefined, {}), seedRollup) &&
    eq(computeDeliverySnapshot(bundle.nodes, undefined, undefined, {}), seedSnapshot),
  "an options object carrying no scope is the same as no options at all",
);

fs.rmSync(BUILD_DIR, { recursive: true, force: true });

if (failures > 0) {
  console.error(`\n${failures} assertion(s) failed`);
  process.exit(1);
}
console.log("\nAll coverage tests passed");
