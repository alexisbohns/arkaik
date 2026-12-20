#!/usr/bin/env node

/**
 * Products — definition resolution, membership, platform menus, the usage
 * index, and the warning-severity validation rules
 * (docs/spec/bundle-format.md § Products).
 */

const { loadSchema } = require("./load-schema");

const {
  resolveProducts,
  productOf,
  productPlatforms,
  effectiveNodePlatforms,
  buildProductUsageIndex,
  productsUsingNode,
  validateBundle,
  parseBundle,
  productWebFormats,
  isFormatId,
  FORMAT_IDS,
} = loadSchema();

let failures = 0;
function assert(cond, message) {
  if (cond) console.log(`PASS: ${message}`);
  else {
    failures++;
    console.log(`FAIL: ${message}`);
  }
}

// --- resolveProducts -------------------------------------------------------
const project = {
  id: "p",
  title: "P",
  metadata: {
    products: [
      { id: "app", title: "End-user app", platforms: ["web", "ios", "android"] },
      { id: "admin", title: "Admin", platforms: ["web"] },
      { id: "api", title: "Public API", platforms: [] },
    ],
  },
};

assert(resolveProducts(project).length === 3, "resolveProducts returns every stored definition");
assert(resolveProducts(project)[1].id === "admin", "resolveProducts preserves stored order");
assert(resolveProducts(undefined).length === 0, "resolveProducts tolerates a missing project");
assert(resolveProducts({ id: "p", title: "P" }).length === 0, "resolveProducts returns [] with no metadata");

const messy = {
  id: "p",
  title: "P",
  metadata: { products: [null, "nope", { id: "app", title: "A", platforms: ["web"] }, ["x"]] },
};
assert(resolveProducts(messy).length === 1, "resolveProducts skips non-object entries");

const dupes = {
  id: "p",
  title: "P",
  metadata: {
    products: [
      { id: "app", title: "First", platforms: ["web"] },
      { id: "app", title: "Second", platforms: ["ios"] },
    ],
  },
};
assert(resolveProducts(dupes).length === 1, "resolveProducts drops duplicate ids");
assert(resolveProducts(dupes)[0].title === "First", "duplicate ids resolve first-wins");

// A blank id is not a declaration — the same `.trim()` rule `validate.ts` uses
// to decide whether the gated rules switch on. The two modules must agree, or
// validation would call such a project product-less while `productPlatforms`
// called it platform-less, and the arity rule would render a single status for
// a project that has simply never heard of products.
const blankIdProject = {
  id: "p",
  title: "P",
  metadata: { products: [{ id: "   ", title: "Blank", platforms: ["web"] }] },
};
assert(resolveProducts(blankIdProject).length === 0, "a blank product id is not a declaration");
assert(
  JSON.stringify(productPlatforms(blankIdProject, null)) === JSON.stringify(["web", "ios", "android"]),
  "a project whose only product has a blank id is degenerate, not platform-less",
);

// --- productOf -------------------------------------------------------------
assert(
  productOf({ species: "view", metadata: { product: "admin" } }) === "admin",
  "productOf reads stored membership on a view",
);
assert(productOf({ species: "flow", metadata: { product: "app" } }) === "app", "productOf works on a flow");
assert(
  productOf({ species: "acceptance", metadata: { product: "admin" } }) === "admin",
  "productOf works on an acceptance",
);
assert(productOf({ species: "view", metadata: {} }) === null, "productOf returns null with no membership");
assert(productOf({ species: "view" }) === null, "productOf returns null with no metadata");
assert(
  productOf({ species: "data-model", metadata: { product: "admin" } }) === null,
  "productOf ignores membership on a data model — theirs is derived",
);
assert(
  productOf({ species: "api-endpoint", metadata: { product: "admin" } }) === null,
  "productOf ignores membership on an API endpoint",
);
assert(
  productOf({ species: "view", metadata: { product: 42 } }) === null,
  "productOf ignores a non-string membership",
);

// --- productPlatforms ------------------------------------------------------
assert(
  JSON.stringify(productPlatforms(project, "admin")) === JSON.stringify(["web"]),
  "productPlatforms returns a named product's menu",
);
assert(
  JSON.stringify(productPlatforms(project, "api")) === JSON.stringify([]),
  "productPlatforms returns an empty menu for a platform-less product",
);
assert(
  JSON.stringify(productPlatforms(project, null)) === JSON.stringify(["web", "ios", "android"]),
  "productPlatforms with null scope returns the union of every declared product, in PLATFORM_IDS order",
);
assert(
  JSON.stringify(productPlatforms(project, "nope")) === JSON.stringify(["web", "ios", "android"]),
  "an unknown product id resolves like the null scope",
);

const noProducts = { id: "p", title: "P" };
assert(
  JSON.stringify(productPlatforms(noProducts, null)) === JSON.stringify(["web", "ios", "android"]),
  "a project declaring no products falls back to PLATFORM_IDS — the degenerate case",
);

const webOnlyProject = {
  id: "p",
  title: "P",
  metadata: { products: [{ id: "admin", title: "Admin", platforms: ["web"] }] },
};
assert(
  JSON.stringify(productPlatforms(webOnlyProject, null)) === JSON.stringify(["web"]),
  "the null-scope union of one web-only product is just web",
);

// --- effectiveNodePlatforms ------------------------------------------------
const adminProduct = { id: "admin", title: "Admin", platforms: ["web"] };
const appProduct = { id: "app", title: "App", platforms: ["web", "ios", "android"] };
const apiProduct = { id: "api", title: "API", platforms: [] };

const view = { species: "view", platforms: ["web", "ios"], metadata: { product: "admin" } };
assert(
  JSON.stringify(effectiveNodePlatforms(view, adminProduct)) === JSON.stringify(["web"]),
  "effectiveNodePlatforms intersects the node against the product menu",
);
assert(
  JSON.stringify(effectiveNodePlatforms(view, appProduct)) === JSON.stringify(["web", "ios"]),
  "a node fully inside the menu is returned unchanged",
);
assert(
  JSON.stringify(effectiveNodePlatforms(view, apiProduct)) === JSON.stringify([]),
  "a platform-less product yields no effective platforms",
);
assert(
  JSON.stringify(effectiveNodePlatforms(view, null)) === JSON.stringify(["web", "ios"]),
  "a null product returns node.platforms unchanged",
);
assert(
  JSON.stringify(effectiveNodePlatforms({ species: "view" }, appProduct)) === JSON.stringify([]),
  "a node with no platforms array yields []",
);

// The PLATFORM_IDS ordering guarantee is load-bearing for UI columns and
// rings, and every other fixture here happens to store platforms already in
// canonical order — so assert it against deliberately reversed input.
const reorderedProject = {
  id: "p",
  title: "P",
  metadata: { products: [{ id: "app", title: "App", platforms: ["android", "web"] }] },
};
assert(
  JSON.stringify(productPlatforms(reorderedProject, "app")) === JSON.stringify(["web", "android"]),
  "productPlatforms returns PLATFORM_IDS order, not stored order",
);
assert(
  JSON.stringify(
    effectiveNodePlatforms(
      { species: "view", platforms: ["android", "web"] },
      { id: "app", title: "App", platforms: ["android", "ios", "web"] },
    ),
  ) === JSON.stringify(["web", "android"]),
  "effectiveNodePlatforms returns PLATFORM_IDS order, not stored order",
);

// --- productsUsingNode -----------------------------------------------------
// V-admin (admin) --displays--> DM-shared <--displays-- V-user (app)
// V-admin --displays--> DM-adminonly           (must NOT read as used by app)
// V-user  --calls--> API-x --queries--> DM-deep (two hops from a view)
// DM-orphan has no edges at all.
// API-x --calls--> V-user is the inbound affordance and must not climb back up.
const usageNodes = [
  { id: "V-admin", species: "view", platforms: ["web"], metadata: { product: "admin" } },
  { id: "V-user", species: "view", platforms: ["web"], metadata: { product: "app" } },
  { id: "V-loose", species: "view", platforms: ["web"] },
  { id: "DM-shared", species: "data-model", platforms: ["web"] },
  { id: "DM-adminonly", species: "data-model", platforms: ["web"] },
  { id: "DM-deep", species: "data-model", platforms: ["web"] },
  { id: "DM-orphan", species: "data-model", platforms: ["web"] },
  { id: "API-x", species: "api-endpoint", platforms: ["web"] },
];
const usageEdges = [
  { id: "e1", edge_type: "displays", source_id: "V-admin", target_id: "DM-shared" },
  { id: "e2", edge_type: "displays", source_id: "V-user", target_id: "DM-shared" },
  { id: "e3", edge_type: "displays", source_id: "V-admin", target_id: "DM-adminonly" },
  { id: "e4", edge_type: "calls", source_id: "V-user", target_id: "API-x" },
  { id: "e5", edge_type: "queries", source_id: "API-x", target_id: "DM-deep" },
  { id: "e6", edge_type: "calls", source_id: "API-x", target_id: "V-user" },
];

const usage = buildProductUsageIndex(usageNodes, usageEdges);
const using = (id) => productsUsingNode(id, usage);

assert(JSON.stringify(using("DM-shared")) === JSON.stringify(["admin", "app"]), "a shared data model lists both products, sorted");
assert(
  JSON.stringify(using("DM-adminonly")) === JSON.stringify(["admin"]),
  "a data model touched only by admin does NOT inherit app through a shared neighbour",
);
assert(JSON.stringify(using("DM-deep")) === JSON.stringify(["app"]), "usage traverses view -> api -> data model");
assert(JSON.stringify(using("API-x")) === JSON.stringify(["app"]), "an endpoint is used by its caller's product");
assert(JSON.stringify(using("DM-orphan")) === JSON.stringify([]), "an orphan data model is used by no product");
assert(JSON.stringify(using("V-user")) === JSON.stringify([]), "the index covers the system layer only, not views");
assert(JSON.stringify(using("nope")) === JSON.stringify([]), "an unknown node id yields []");

const looseEdges = [{ id: "e7", edge_type: "displays", source_id: "V-loose", target_id: "DM-orphan" }];
const looseUsage = buildProductUsageIndex(usageNodes, looseEdges);
assert(
  JSON.stringify(productsUsingNode("DM-orphan", looseUsage)) === JSON.stringify([]),
  "a consumer with no membership contributes no product",
);

// --- validation: every product finding is a warning -------------------------
function findingsFor(bundle) {
  const result = validateBundle(bundle);
  return { result, rules: result.findings.map((f) => f.rule) };
}

const node = (over) => ({
  id: "V-1",
  project_id: "p",
  species: "view",
  title: "V",
  status: "live",
  platforms: ["web"],
  ...over,
});

// Timestamps are required at error severity, so every fixture here carries
// them: the whole point of the block is asserting `valid === true` while
// product findings pile up, and a missing created_at would mask that.
const bundleWith = (products, nodes, edges = []) => ({
  version: "2",
  project: {
    id: "p",
    title: "P",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    metadata: { products },
  },
  nodes,
  edges,
});

// Duplicate + malformed ids
const idsBundle = bundleWith(
  [
    { id: "app", title: "A", platforms: ["web"] },
    { id: "app", title: "B", platforms: ["web"] },
    { id: "Not Kebab", title: "C", platforms: ["web"] },
  ],
  [node({ metadata: { product: "app" } })],
);
const ids = findingsFor(idsBundle);
assert(ids.rules.includes("product-duplicate-id"), "a duplicate product id is reported");
assert(ids.rules.includes("product-invalid-id"), "a non-kebab-case product id is reported");
assert(ids.result.valid === true, "product id problems never invalidate the bundle");

// A clean, unique, kebab-case set says nothing.
const cleanIds = findingsFor(
  bundleWith(
    [
      { id: "app", title: "A", platforms: ["web"] },
      { id: "admin-dashboard", title: "B", platforms: ["web"] },
    ],
    [node({ metadata: { product: "app" } })],
  ),
);
assert(
  !cleanIds.rules.includes("product-duplicate-id") && !cleanIds.rules.includes("product-invalid-id"),
  "a well-formed unique product set raises no id findings",
);

// A blank id is one finding, not a project-wide cascade: it must not count as
// a declaration and switch the membership rules on.
const blankId = findingsFor(
  bundleWith([{ id: "", title: "Blank", platforms: ["web"] }], [node({ metadata: {} })]),
);
assert(blankId.rules.includes("product-invalid-id"), "a blank product id is reported");
assert(
  !blankId.rules.includes("unassigned-membership"),
  "a blank product id is not a declaration — it does not switch on the membership rules",
);

// Unknown reference
const unknown = findingsFor(
  bundleWith([{ id: "app", title: "A", platforms: ["web"] }], [node({ metadata: { product: "ghost" } })]),
);
assert(unknown.rules.includes("product-unknown-reference"), "membership naming no declared product is reported");
assert(unknown.result.valid === true, "an unknown product reference never invalidates the bundle");
assert(
  !cleanIds.rules.includes("product-unknown-reference"),
  "membership naming a declared product is not reported",
);

// Membership is a local authoring mistake in *any* project: a node naming a
// product before `project.metadata.products` exists is still a dangling
// reference, and a data model never stores membership at all.
const undeclared = findingsFor({
  version: "2",
  project: { id: "p", title: "P", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" },
  nodes: [
    node({ metadata: { product: "app" } }),
    node({ id: "DM-2", species: "data-model", metadata: { product: "app" } }),
  ],
  edges: [],
});
assert(
  undeclared.rules.includes("product-unknown-reference"),
  "membership is reported even when the project declares no products",
);
assert(
  undeclared.rules.includes("product-membership-wrong-species"),
  "membership on a data model is reported even when the project declares no products",
);
assert(
  !undeclared.rules.includes("unassigned-membership") &&
    !undeclared.rules.includes("acceptance-product-unassigned"),
  "the unassigned rules stay silent until the project declares products",
);

// Containment
const containment = findingsFor(
  bundleWith(
    [{ id: "admin", title: "Admin", platforms: ["web"] }],
    [node({ platforms: ["web", "ios"], metadata: { product: "admin" } })],
  ),
);
assert(
  containment.rules.includes("product-platform-not-in-menu"),
  "a node platform outside its product's menu is reported",
);
assert(containment.result.valid === true, "containment is a warning, never an error");
assert(
  !cleanIds.rules.includes("product-platform-not-in-menu"),
  "a node fully inside its product's menu is not reported",
);

// Membership on the wrong species
const wrongSpecies = findingsFor(
  bundleWith(
    [{ id: "app", title: "A", platforms: ["web"] }],
    [node({ id: "DM-1", species: "data-model", metadata: { product: "app" } })],
  ),
);
assert(
  wrongSpecies.rules.includes("product-membership-wrong-species"),
  "membership on a data model is reported",
);
assert(
  wrongSpecies.result.findings.some((f) => f.message.includes("data-model membership is derived")),
  "the wrong-species message names the species",
);

// A flow stores membership like any other member species.
const flowMembership = findingsFor(
  bundleWith(
    [{ id: "app", title: "A", platforms: ["web"] }],
    [
      node({
        id: "F-1",
        species: "flow",
        metadata: { product: "app", playlist: { entries: [] } },
      }),
    ],
  ),
);
assert(
  !flowMembership.rules.includes("product-membership-wrong-species"),
  "a flow storing membership is not reported as the wrong species",
);

// A node with no species at all must not produce an "undefined membership"
// message — it falls back rather than interpolating the missing value.
const noSpecies = findingsFor(
  bundleWith([{ id: "app", title: "A", platforms: ["web"] }], [node({ species: undefined, metadata: { product: "app" } })]),
);
assert(
  noSpecies.result.findings.some(
    (f) =>
      f.rule === "product-membership-wrong-species" &&
      f.message.includes("only meaningful on flow, view, and acceptance nodes"),
  ),
  "a node with no species gets the fallback wrong-species message, not \"undefined membership\"",
);

// Unassigned flow/view
const unassigned = findingsFor(
  bundleWith([{ id: "app", title: "A", platforms: ["web"] }], [node({ metadata: {} })]),
);
assert(unassigned.rules.includes("unassigned-membership"), "an unassigned view is reported when products exist");

// Unassigned anchorless acceptance
const anchorless = findingsFor(
  bundleWith(
    [{ id: "app", title: "A", platforms: ["web"] }],
    [node({ id: "AC-1", species: "acceptance", metadata: {} })],
  ),
);
assert(
  anchorless.rules.includes("acceptance-product-unassigned"),
  "an anchorless acceptance with no membership is reported",
);

// Covers spanning two products
const spanning = findingsFor(
  bundleWith(
    [
      { id: "app", title: "A", platforms: ["web"] },
      { id: "admin", title: "B", platforms: ["web"] },
    ],
    [
      node({ id: "V-a", metadata: { product: "app" } }),
      node({ id: "V-b", metadata: { product: "admin" } }),
      node({ id: "AC-1", species: "acceptance", metadata: {} }),
    ],
    [
      { id: "e1", project_id: "p", edge_type: "covers", source_id: "AC-1", target_id: "V-a" },
      { id: "e2", project_id: "p", edge_type: "covers", source_id: "AC-1", target_id: "V-b" },
    ],
  ),
);
assert(
  spanning.rules.includes("acceptance-covers-span-products"),
  "an acceptance covering two products is reported",
);
assert(
  !spanning.rules.includes("acceptance-product-unassigned"),
  "an acceptance that covers something derives membership and is not reported unassigned",
);

// One acceptance, two anchors, one product — derived membership does not span.
const oneProduct = findingsFor(
  bundleWith(
    [{ id: "app", title: "A", platforms: ["web"] }],
    [
      node({ id: "V-a", metadata: { product: "app" } }),
      node({ id: "V-b", metadata: { product: "app" } }),
      node({ id: "AC-1", species: "acceptance", metadata: {} }),
    ],
    [
      { id: "e1", project_id: "p", edge_type: "covers", source_id: "AC-1", target_id: "V-a" },
      { id: "e2", project_id: "p", edge_type: "covers", source_id: "AC-1", target_id: "V-b" },
    ],
  ),
);
assert(
  !oneProduct.rules.includes("acceptance-covers-span-products"),
  "an acceptance whose anchors all sit in one product is not reported as spanning",
);

// The degenerate case is silent
const PRODUCT_RULES = [
  "product-duplicate-id",
  "product-invalid-id",
  "product-unknown-reference",
  "product-platform-not-in-menu",
  "product-membership-wrong-species",
  "unassigned-membership",
  "acceptance-product-unassigned",
  "acceptance-covers-span-products",
];

const silent = validateBundle({
  version: "2",
  project: {
    id: "p",
    title: "P",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  },
  nodes: [node({ metadata: {} })],
  edges: [],
});
assert(
  silent.findings.every((f) => !PRODUCT_RULES.includes(f.rule)),
  "a project declaring no products raises no product findings",
);

// The degenerate-case guarantee, asserted across every species rather than
// inferred from the one-view fixture above: no `products` key and no
// `metadata.product` anywhere means not one product finding. Two of the rules
// fire regardless of whether products are declared, so this is what keeps them
// honest — every project that has never heard of products stays silent.
const untouched = validateBundle({
  version: "2",
  project: {
    id: "p",
    title: "P",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  },
  nodes: [
    node({ metadata: {} }),
    node({ id: "F-1", species: "flow", metadata: { playlist: { entries: [] } } }),
    node({ id: "DM-1", species: "data-model", metadata: {} }),
    node({ id: "API-1", species: "api-endpoint", metadata: {} }),
    node({ id: "AC-1", species: "acceptance", metadata: {} }),
  ],
  edges: [],
});
assert(
  untouched.findings.filter((f) => PRODUCT_RULES.includes(f.rule)).length === 0,
  "a bundle with no product metadata anywhere raises zero product findings, across every species",
);

// Every product finding across every fixture above is a warning.
const everyResult = [
  ids,
  cleanIds,
  blankId,
  unknown,
  undeclared,
  containment,
  wrongSpecies,
  flowMembership,
  noSpecies,
  unassigned,
  anchorless,
  spanning,
  oneProduct,
];
assert(
  everyResult
    .flatMap((entry) => entry.result.findings)
    .filter((f) => PRODUCT_RULES.includes(f.rule))
    .every((f) => f.severity === "warning"),
  "every product finding is warning severity",
);

// --- web formats (docs/superpowers/specs/2026-12-20-web-screen-formats-design.md) ---
assert(JSON.stringify(FORMAT_IDS) === JSON.stringify(["mobile", "desktop"]), "FORMAT_IDS is mobile then desktop");
assert(isFormatId("mobile") && isFormatId("desktop"), "isFormatId accepts the known formats");
assert(!isFormatId("tablet") && !isFormatId("__proto__") && !isFormatId(null) && !isFormatId(1), "isFormatId rejects everything else");

const formatsProduct = (over) => ({ id: "jeu", title: "Jeu", platforms: ["web"], ...over });
assert(
  JSON.stringify(productWebFormats(formatsProduct({ web_formats: ["desktop", "mobile", "desktop"] }))) ===
    JSON.stringify(["mobile", "desktop"]),
  "productWebFormats deduplicates and orders by FORMAT_IDS",
);
assert(
  JSON.stringify(productWebFormats(formatsProduct({ web_formats: ["desktop", "tablet", 3] }))) === JSON.stringify(["desktop"]),
  "productWebFormats drops unknown ids",
);
assert(
  productWebFormats(formatsProduct({ platforms: ["ios"], web_formats: ["mobile"] })).length === 0,
  "productWebFormats is [] when the product has no web platform",
);
assert(productWebFormats(formatsProduct({ web_formats: "mobile" })).length === 0, "productWebFormats is [] for a non-array web_formats");
assert(productWebFormats(formatsProduct()).length === 0, "productWebFormats is [] for a product with no web_formats");
assert(productWebFormats(formatsProduct({ platforms: "web", web_formats: ["mobile"] })).length === 0, "productWebFormats is [] for malformed platforms");
assert(productWebFormats(null).length === 0 && productWebFormats(undefined).length === 0, "productWebFormats tolerates null and undefined");

const formatsBundle = (products, nodes = []) => ({
  version: "2",
  project: {
    id: "p",
    title: "P",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    metadata: { products },
  },
  nodes,
  edges: [],
});

const roundTrip = parseBundle(
  formatsBundle(
    [formatsProduct({ web_formats: ["mobile", "desktop"] })],
    [
      node({
        metadata: {
          product: "jeu",
          webFormatScreenshots: { mobile: "assets/m.png", desktop: "assets/d.png" },
          webFormatScreenshotMeta: { mobile: { source: "manual", form: "path", ci_order: 3 } },
        },
      }),
    ],
  ),
);
assert(roundTrip.success, "parseBundle accepts web_formats and the format screenshot fields");
assert(
  roundTrip.success &&
    JSON.stringify(roundTrip.data.project.metadata.products[0].web_formats) === JSON.stringify(["mobile", "desktop"]) &&
    roundTrip.data.nodes[0].metadata.webFormatScreenshots.desktop === "assets/d.png" &&
    roundTrip.data.nodes[0].metadata.webFormatScreenshotMeta.mobile.ci_order === 3,
  "parseBundle round-trips web_formats, webFormatScreenshots and webFormatScreenshotMeta",
);
assert(
  !parseBundle(formatsBundle([formatsProduct({ web_formats: ["tablet"] })])).success,
  "parseBundle rejects web_formats: [tablet]",
);
assert(
  !parseBundle(formatsBundle([formatsProduct()], [node({ metadata: { webFormatScreenshots: { tablet: "x.png" } } })])).success,
  "parseBundle rejects a format screenshot keyed by an unknown format",
);

const withoutWeb = findingsFor(formatsBundle([formatsProduct({ platforms: ["ios"], web_formats: ["mobile"] })]));
assert(withoutWeb.rules.includes("product-web-formats-without-web"), "web_formats on a product without web is reported");
assert(withoutWeb.result.valid === true, "product-web-formats-without-web never invalidates the bundle");
assert(
  withoutWeb.result.findings.find((f) => f.rule === "product-web-formats-without-web").severity === "warning",
  "product-web-formats-without-web is a warning",
);
assert(
  !findingsFor(formatsBundle([formatsProduct({ web_formats: ["mobile"] })])).rules.includes("product-web-formats-without-web"),
  "web_formats on a web product is silent",
);

const desktopShot = { product: "jeu", webFormatScreenshots: { desktop: "assets/d.png" } };
const offMenu = findingsFor(formatsBundle([formatsProduct({ web_formats: ["mobile"] })], [node({ metadata: desktopShot })]));
assert(offMenu.rules.includes("screenshot-format-not-in-menu"), "a desktop shot on a mobile-only product is reported");
assert(offMenu.result.valid === true, "screenshot-format-not-in-menu never invalidates the bundle");
assert(
  offMenu.result.findings.find((f) => f.rule === "screenshot-format-not-in-menu").path === "nodes[0].metadata.webFormatScreenshots",
  "screenshot-format-not-in-menu points at the format shots",
);
assert(
  !findingsFor(formatsBundle([formatsProduct({ web_formats: ["mobile", "desktop"] })], [node({ metadata: desktopShot })])).rules.includes(
    "screenshot-format-not-in-menu",
  ),
  "a shot inside the menu is silent",
);
assert(
  findingsFor(formatsBundle([formatsProduct()], [node({ metadata: desktopShot })])).rules.includes("screenshot-format-not-in-menu"),
  "a product declaring no formats has an empty menu, so any format shot is reported",
);
assert(
  !findingsFor(formatsBundle([formatsProduct({ web_formats: ["mobile"] })], [node({ metadata: { webFormatScreenshots: { desktop: "assets/d.png" } } })])).rules.includes(
    "screenshot-format-not-in-menu",
  ),
  "a view naming no product is silent",
);
assert(
  !findingsFor(formatsBundle([formatsProduct({ web_formats: ["mobile"] })], [node({ metadata: { ...desktopShot, product: "nope" } })])).rules.includes(
    "screenshot-format-not-in-menu",
  ),
  "a view naming an undeclared product is silent",
);

process.exit(failures === 0 ? 0 : 1);
