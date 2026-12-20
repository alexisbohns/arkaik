import {
  EDGE_TYPE_IDS,
  PLATFORM_IDS,
  SPECIES_IDS,
  STATUS_IDS,
  VALID_EDGE_SEMANTICS,
  VALUE_IDS,
  type EdgeTypeId,
  type SpeciesId,
  type ValueId,
} from "./ids";
import { SPECIES_PREFIXES } from "./id-gen";
import { decisionStatusOf, lifecycleStatusForDecision } from "./decision";
import {
  ANTICIPATED_STAKE_SPECIES,
  QUALITY_STAKE_SPECIES,
  STAKE_LIFECYCLE_STATUSES,
  USER_FACING_STAKE_SPECIES,
  stakeCatalogOf,
  stakeProvenanceOf,
  stakeSpeciesOf,
} from "./stake";
import { ANSWER_TYPE_FOR_STAKE_SPECIES, OPTION_LIFECYCLE_STATUSES } from "./option";
import type { NodeMetadata } from "./bundle";
import type { PlaylistEntry } from "./playlist";
import { crossCheckJournal } from "./journal";
import { isBuiltInMapId, MAP_FLOW_PLATFORMS_MODES, MAP_MINIMAP_COLOR_MODES, MAP_VIEW_PLATFORMS_MODES } from "./maps";
import { PRODUCT_MEMBERSHIP_SPECIES, productWebFormats, resolveProducts } from "./products";
import { CROSS_SURFACE_ID } from "./quality";
import { validateWeighingSection } from "./weighing-validate";

/**
 * Semantic validation for Arkaik ProjectBundles.
 *
 * These are the graph rules JSON Schema cannot express — duplicate IDs,
 * dangling edge endpoints, playlist↔composes coherence, flow cycles,
 * species/edge-type semantics — which is why zod/code is the canonical
 * definition (`docs/spec/toolchain.md` § @arkaik/schema). The rule set is a
 * faithful port of the standalone validator in
 * `docs/arkaik-skill/scripts/validate-bundle.js`; a parity fixture test keeps
 * the two in agreement.
 *
 * Deliberately zod-free (only plain ID lists from ./ids, no schema imports):
 * the esbuild-bundled standalone validator is built from this file, and
 * pulling zod in would bloat it for no benefit — this logic never calls into
 * zod at runtime. Shape parsing against the zod schemas lives in parse.ts.
 */

export type Severity = "error" | "warning";

/** A single validation finding with a JSON path, rule id, and severity. */
export interface ValidationFinding {
  /** JSON path to the offending value, e.g. `nodes[3].platforms`. */
  path: string;
  /** Stable rule identifier, e.g. `duplicate-node-id`. */
  rule: string;
  /** Human-readable description of the problem. */
  message: string;
  severity: Severity;
}

export interface ValidationResult {
  /** True when there are no `error`-severity findings. Warnings do not fail. */
  valid: boolean;
  /** All findings (errors and warnings), in the order they were detected. */
  findings: ValidationFinding[];
  /** The subset of `findings` with severity `error`. */
  errors: ValidationFinding[];
  /** The subset of `findings` with severity `warning`. */
  warnings: ValidationFinding[];
}

const VALID_STAGES = ["beta", "monitoring", "deprecated"];
const VALID_VIEW_CARD_VARIANTS = ["compact", "large"];

// Data URIs are the "Lokal / legacy" asset form (docs/spec/bundle-format.md
// § Asset Values) — tolerated, but a bundle carrying several unbounded
// inline images is a size bomb. Matches the app's own upload cap
// (components/panels/PlatformVariants.tsx MAX_FILE_SIZE) so a screenshot
// the app itself would accept never triggers this warning.
const MAX_SCREENSHOT_DATA_URI_BYTES = 2 * 1024 * 1024;

/** Estimated decoded byte length of a `data:` URI's base64 payload. */
function estimateDataUriBytes(dataUri: string): number {
  const comma = dataUri.indexOf(",");
  if (comma === -1) return 0;
  const payload = dataUri.slice(comma + 1);
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return Math.floor((payload.length * 3) / 4) - padding;
}

function isIsoDate(value: unknown): boolean {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

// Loose views over the bundle: validateBundle accepts unknown input and reports
// structural problems as findings rather than throwing, so it must not assume
// the strict types hold before the checks below have run.
type LooseNode = Record<string, unknown>;
type LooseEdge = Record<string, unknown>;

/**
 * Validate a ProjectBundle against the full semantic rule set. Returns
 * structured findings (JSON path + rule id + message + severity). Warnings do
 * not make a bundle invalid; only `error`-severity findings do.
 */
export function validateBundle(input: unknown): ValidationResult {
  const findings: ValidationFinding[] = [];
  const error = (path: string, rule: string, message: string) =>
    findings.push({ path, rule, message, severity: "error" });
  const warn = (path: string, rule: string, message: string) =>
    findings.push({ path, rule, message, severity: "warning" });

  const result = (): ValidationResult => {
    const errors = findings.filter((f) => f.severity === "error");
    const warnings = findings.filter((f) => f.severity === "warning");
    return { valid: errors.length === 0, findings, errors, warnings };
  };

  // --- Structural guards (mirror the standalone validator's FATAL checks) ---
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    error("", "bundle-shape", "Bundle must be an object with project, nodes, and edges.");
    return result();
  }

  const bundle = input as Record<string, unknown>;
  const project = bundle.project as Record<string, unknown> | undefined;
  const nodesRaw = bundle.nodes;
  const edgesRaw = bundle.edges;

  if (!project || !nodesRaw || !edgesRaw) {
    error("", "bundle-shape", "Missing top-level keys (project, nodes, edges).");
    return result();
  }
  if (!Array.isArray(nodesRaw)) {
    error("nodes", "bundle-shape", "nodes must be an array.");
    return result();
  }
  if (!Array.isArray(edgesRaw)) {
    error("edges", "bundle-shape", "edges must be an array.");
    return result();
  }

  const nodes = nodesRaw as LooseNode[];
  const edges = edgesRaw as LooseEdge[];

  const nodeMap = new Map<string, LooseNode>();
  const nodeIds = new Set<string>();

  // --- Project-level checks ---
  if (!project.id) error("project.id", "project-id-required", "project.id is missing");
  if (typeof project.title !== "string" || !project.title.trim()) {
    error("project.title", "title-non-empty", "project.title is missing or empty");
  }
  if (!project.created_at) {
    error("project.created_at", "timestamp-required", "project.created_at is missing");
  }
  if (!project.updated_at) {
    error("project.updated_at", "timestamp-required", "project.updated_at is missing");
  }
  if (project.created_at && !isIsoDate(project.created_at)) {
    warn("project.created_at", "iso-timestamp", "project.created_at is not a valid ISO 8601 timestamp");
  }
  if (project.updated_at && !isIsoDate(project.updated_at)) {
    warn("project.updated_at", "iso-timestamp", "project.updated_at is not a valid ISO 8601 timestamp");
  }
  const projectMetadata = project.metadata as Record<string, unknown> | undefined;
  if (
    projectMetadata &&
    projectMetadata.view_card_variant !== undefined &&
    !VALID_VIEW_CARD_VARIANTS.includes(projectMetadata.view_card_variant as string)
  ) {
    error(
      "project.metadata.view_card_variant",
      "view-card-variant",
      `project.metadata.view_card_variant must be one of ${VALID_VIEW_CARD_VARIANTS.join(", ")} (import rejects other values)`,
    );
  }

  // --- Node checks ---
  nodes.forEach((node, i) => {
    const base = `nodes[${i}]`;
    const nodeId = node.id as string;

    // Unique ID
    if (nodeIds.has(nodeId)) {
      error(`${base}.id`, "duplicate-node-id", `Duplicate node ID: ${nodeId}`);
    }
    nodeIds.add(nodeId);
    nodeMap.set(nodeId, node);

    // Title present and non-empty (import renders it; empty titles show blank)
    if (typeof node.title !== "string" || !node.title.trim()) {
      error(`${base}.title`, "title-non-empty", `Node ${nodeId}: title is missing or empty`);
    }

    // Species prefix
    const species = node.species as string;
    const expectedPrefix = (SPECIES_PREFIXES as Record<string, string | undefined>)[species];
    if (expectedPrefix && !(typeof nodeId === "string" && nodeId.startsWith(expectedPrefix))) {
      error(
        `${base}.id`,
        "species-prefix",
        `Node ${nodeId}: species "${species}" should have prefix "${expectedPrefix}"`,
      );
    }

    // Valid species
    if (!SPECIES_IDS.includes(species as SpeciesId)) {
      error(`${base}.species`, "valid-species", `Node ${nodeId}: invalid species "${species}"`);
    }

    // project_id match
    if (node.project_id !== project.id) {
      error(
        `${base}.project_id`,
        "project-id-match",
        `Node ${nodeId}: project_id "${node.project_id}" does not match project.id "${project.id}"`,
      );
    }

    // Valid status
    if (!STATUS_IDS.includes(node.status as (typeof STATUS_IDS)[number])) {
      error(`${base}.status`, "valid-status", `Node ${nodeId}: invalid status "${node.status}"`);
    }

    // Platforms. Decisions, stakes and options are platform-agnostic records
    // (spec §1): an empty array is their expected shape, not missing data.
    const platforms = node.platforms as unknown[] | undefined;
    if (!platforms || platforms.length === 0) {
      if (species !== "decision" && species !== "stake" && species !== "option") {
        error(`${base}.platforms`, "platforms-non-empty", `Node ${nodeId}: platforms array is empty or missing`);
      }
    } else {
      for (const p of platforms) {
        if (!PLATFORM_IDS.includes(p as (typeof PLATFORM_IDS)[number])) {
          error(`${base}.platforms`, "valid-platform", `Node ${nodeId}: invalid platform "${p}"`);
        }
      }
    }

    // Metadata sub-fields
    const md = (node.metadata as Record<string, unknown>) || {};
    if (md.stage !== undefined && !VALID_STAGES.includes(md.stage as string)) {
      error(`${base}.metadata.stage`, "valid-stage", `Node ${nodeId}: invalid metadata.stage "${md.stage}"`);
    }
    const platformNotes = md.platformNotes as Record<string, unknown> | undefined;
    if (platformNotes) {
      for (const p of Object.keys(platformNotes)) {
        if (!PLATFORM_IDS.includes(p as (typeof PLATFORM_IDS)[number])) {
          error(
            `${base}.metadata.platformNotes`,
            "valid-platform",
            `Node ${nodeId}: platformNotes has invalid platform "${p}"`,
          );
        }
      }
    }
    const platformStatuses = md.platformStatuses as Record<string, unknown> | undefined;
    if (platformStatuses) {
      for (const [p, s] of Object.entries(platformStatuses)) {
        if (!PLATFORM_IDS.includes(p as (typeof PLATFORM_IDS)[number])) {
          error(
            `${base}.metadata.platformStatuses`,
            "valid-platform",
            `Node ${nodeId}: platformStatuses has invalid platform "${p}"`,
          );
        } else if (Array.isArray(platforms) && !platforms.includes(p)) {
          warn(
            `${base}.metadata.platformStatuses`,
            "platform-statuses-subset",
            `Node ${nodeId}: platformStatuses covers platform "${p}" not in node.platforms`,
          );
        }
        if (!STATUS_IDS.includes(s as (typeof STATUS_IDS)[number])) {
          error(
            `${base}.metadata.platformStatuses`,
            "valid-status",
            `Node ${nodeId}: platformStatuses has invalid status "${s}" for platform "${p}"`,
          );
        }
      }
    }
    // Format shots (`web` only) are judged by the same size guidance as platform shots.
    for (const field of ["platformScreenshots", "webFormatScreenshots"] as const) {
      const shots = md[field] as Record<string, unknown> | undefined;
      if (!shots) continue;
      for (const [slot, value] of Object.entries(shots)) {
        if (typeof value === "string" && value.startsWith("data:")) {
          const bytes = estimateDataUriBytes(value);
          if (bytes > MAX_SCREENSHOT_DATA_URI_BYTES) {
            warn(
              `${base}.metadata.${field}`,
              "screenshot-data-uri-size",
              `Node ${nodeId}: ${field}.${slot} is a ${(bytes / (1024 * 1024)).toFixed(1)}MB data URI, above the ${MAX_SCREENSHOT_DATA_URI_BYTES / (1024 * 1024)}MB guidance (docs/spec/bundle-format.md § Asset Values) — consider a relative path or hosted URL instead`,
            );
          }
        }
      }
    }

    // Acceptance fields (spec §3.1/§4). gherkin/values are the acceptance's
    // How/Why; on any other species they are almost certainly a mistake.
    // Missing on an acceptance is a warning — title-only drafts are legal.
    const gherkin = md.gherkin;
    const values = md.values;
    if (species === "acceptance") {
      if (typeof gherkin !== "string" || !gherkin.trim()) {
        warn(
          `${base}.metadata.gherkin`,
          "acceptance-gherkin-missing",
          `Acceptance ${nodeId}: metadata.gherkin is missing or empty (one Given/When/Then scenario expected)`,
        );
      }
      if (!Array.isArray(values) || values.length === 0) {
        warn(
          `${base}.metadata.values`,
          "acceptance-values-missing",
          `Acceptance ${nodeId}: metadata.values is missing or empty (assign 1-3 value elements)`,
        );
      }
    } else {
      if (gherkin !== undefined) {
        warn(`${base}.metadata.gherkin`, "gherkin-species", `Node ${nodeId}: metadata.gherkin is only meaningful on acceptance nodes`);
      }
      if (values !== undefined) {
        warn(`${base}.metadata.values`, "values-species", `Node ${nodeId}: metadata.values is only meaningful on acceptance nodes`);
      }
    }
    if (Array.isArray(values)) {
      for (const v of values) {
        if (!VALUE_IDS.includes(v as ValueId)) {
          error(`${base}.metadata.values`, "valid-value", `Node ${nodeId}: invalid value element "${v}"`);
        }
      }
    }

    // Refs (docs/spec/bundle-format.md § References). external_status /
    // status_mapped are advisory display data and MUST NOT mutate node.status —
    // the validator only checks them, it never writes back. Unrecognized `type`
    // values are preserved, never flagged.
    const refs = md.refs as unknown[] | undefined;
    if (Array.isArray(refs)) {
      const refIds = new Set<string>();
      refs.forEach((ref, ri) => {
        const r = (ref ?? {}) as Record<string, unknown>;
        const refBase = `${base}.metadata.refs[${ri}]`;
        const refId = r.id;
        if (typeof refId !== "string" || !refId.trim()) {
          error(`${refBase}.id`, "ref-id-required", `Node ${nodeId}: ref is missing an id`);
        } else if (refIds.has(refId)) {
          error(`${refBase}.id`, "duplicate-ref-id", `Node ${nodeId}: duplicate ref id "${refId}"`);
        } else {
          refIds.add(refId);
        }
        if (typeof r.url !== "string" || !r.url.trim()) {
          error(`${refBase}.url`, "ref-url-required", `Node ${nodeId}: ref "${refId}" is missing a url`);
        }
        if (
          r.status_mapped !== undefined &&
          !STATUS_IDS.includes(r.status_mapped as (typeof STATUS_IDS)[number])
        ) {
          error(
            `${refBase}.status_mapped`,
            "valid-status",
            `Node ${nodeId}: ref "${refId}" has invalid status_mapped "${r.status_mapped}"`,
          );
        }
      });
    }

    // Decision rules (spec §7). Warnings only: hand-edited bundles must not brick.
    const decisionStatus = md.decision_status;
    if (decisionStatus !== undefined && species !== "decision") {
      warn(
        `${base}.metadata.decision_status`,
        "decision-status-wrong-species",
        `decision_status is meaningful on decision nodes only; "${nodeId}" is a ${species}.`,
      );
    }
    if (species === "decision") {
      const effective = decisionStatusOf({ metadata: node.metadata as NodeMetadata | undefined });
      const expected = lifecycleStatusForDecision(effective);
      if (node.status !== expected) {
        warn(
          `${base}.status`,
          "decision-lifecycle-mismatch",
          `Decision "${nodeId}" is ${effective}, whose lifecycle status should be "${expected}", but status is "${node.status}" (spec §2).`,
        );
      }
    }

    // Flow must have playlist
    if (species === "flow") {
      const playlist = md.playlist as { entries?: unknown[] } | undefined;
      if (!node.metadata || !playlist || !playlist.entries) {
        error(`${base}.metadata.playlist`, "flow-playlist-required", `Flow ${nodeId}: missing metadata.playlist.entries`);
      } else if (playlist.entries.length === 0) {
        warn(`${base}.metadata.playlist`, "flow-playlist-empty", `Flow ${nodeId}: playlist is empty`);
      }
    }
  });

  // --- root_node_id ---
  const rootNodeId = project.root_node_id as string | undefined;
  if (rootNodeId && !nodeIds.has(rootNodeId)) {
    error(
      "project.root_node_id",
      "root-node-exists",
      `project.root_node_id "${rootNodeId}" does not reference an existing node`,
    );
  }

  // --- Stored map definitions (docs/spec/maps.md § Validation) ---
  // Warning severity only: a stale or dangling map must never fail an import
  // or a CI gate. Non-object entries and missing id/title are shape concerns
  // (parse.ts / the JSON Schema); here we cross-check against the graph.
  // Display options are renderer hints: an unknown mode falls back to the
  // default rather than blanking the card, so this stays a warning too.
  const checkMapDisplay = (display: unknown, path: string, subject: string) => {
    if (typeof display !== "object" || display === null || Array.isArray(display)) return;
    const options = display as Record<string, unknown>;

    const modes: Array<[string, readonly string[]]> = [
      ["flow_platforms", MAP_FLOW_PLATFORMS_MODES],
      ["view_platforms", MAP_VIEW_PLATFORMS_MODES],
      ["minimap_color", MAP_MINIMAP_COLOR_MODES],
    ];

    for (const [key, allowed] of modes) {
      const value = options[key];
      if (value !== undefined && (typeof value !== "string" || !allowed.includes(value))) {
        warn(
          `${path}.${key}`,
          "map-unknown-display",
          `${subject} sets ${key} to "${String(value)}"; expected one of ${allowed.join(", ")} (renderers fall back to the default)`,
        );
      }
    }

    if (options.images !== undefined && typeof options.images !== "boolean") {
      warn(
        `${path}.images`,
        "map-unknown-display",
        `${subject} sets images to a non-boolean value (renderers fall back to the default)`,
      );
    }
  };

  const mapDisplayOverrides = projectMetadata?.map_display;
  if (typeof mapDisplayOverrides === "object" && mapDisplayOverrides !== null && !Array.isArray(mapDisplayOverrides)) {
    for (const [mapId, display] of Object.entries(mapDisplayOverrides as Record<string, unknown>)) {
      checkMapDisplay(display, `project.metadata.map_display.${mapId}`, `Map "${mapId}"`);
    }
  }

  const storedMaps = projectMetadata?.maps;
  if (Array.isArray(storedMaps)) {
    const seenMapIds = new Set<string>();
    storedMaps.forEach((definition, index) => {
      if (typeof definition !== "object" || definition === null || Array.isArray(definition)) return;
      const map = definition as Record<string, unknown>;
      const path = `project.metadata.maps[${index}]`;
      const mapId = typeof map.id === "string" ? map.id : undefined;

      if (mapId !== undefined) {
        if (seenMapIds.has(mapId)) {
          warn(`${path}.id`, "map-duplicate-id", `Duplicate map id "${mapId}"`);
        }
        seenMapIds.add(mapId);
        if (isBuiltInMapId(mapId)) {
          warn(`${path}.id`, "map-shadows-built-in", `Map id "${mapId}" shadows a built-in map and will be ignored`);
        }
      }

      const mapRoot = map.root_node_id;
      if (typeof mapRoot === "string" && !nodeIds.has(mapRoot)) {
        warn(
          `${path}.root_node_id`,
          "map-unknown-root",
          `Map "${mapId ?? index}" anchors on "${mapRoot}" which does not reference an existing node`,
        );
      }

      if (Array.isArray(map.species)) {
        map.species.forEach((value, valueIndex) => {
          if (typeof value === "string" && !SPECIES_IDS.includes(value as SpeciesId)) {
            warn(
              `${path}.species[${valueIndex}]`,
              "map-unknown-species",
              `Map "${mapId ?? index}" filters on unknown species "${value}"`,
            );
          }
        });
      }

      if (Array.isArray(map.edge_types)) {
        map.edge_types.forEach((value, valueIndex) => {
          if (typeof value === "string" && !EDGE_TYPE_IDS.includes(value as EdgeTypeId)) {
            warn(
              `${path}.edge_types[${valueIndex}]`,
              "map-unknown-edge-type",
              `Map "${mapId ?? index}" filters on unknown edge type "${value}"`,
            );
          }
        });
      }

      checkMapDisplay(map.display, `${path}.display`, `Map "${mapId ?? index}"`);
    });
  }

  // --- Products (docs/spec/bundle-format.md § Products) ---
  // Warning severity only, matching the stored-maps block above. Containment
  // here is cross-object and time-dependent — narrowing a product's platform
  // menu would retroactively invalidate every node in it — so an error would
  // fail CI on what is a product decision, not a corruption. Every projection
  // degrades safely anyway: `effectiveNodePlatforms` intersects.
  const storedProducts = projectMetadata?.products;
  const declaredProductIds = new Set<string>();

  if (Array.isArray(storedProducts)) {
    const seenProductIds = new Set<string>();
    storedProducts.forEach((definition, index) => {
      if (typeof definition !== "object" || definition === null || Array.isArray(definition)) return;
      const product = definition as Record<string, unknown>;
      const path = `project.metadata.products[${index}]`;
      const productId = typeof product.id === "string" ? product.id : undefined;
      if (productId === undefined) return;

      if (seenProductIds.has(productId)) {
        warn(`${path}.id`, "product-duplicate-id", `Duplicate product id "${productId}" — the first wins`);
      } else {
        seenProductIds.add(productId);
        // A blank id still warns below, but must not count as a *declaration*:
        // it would switch the membership rules on and bury the real problem
        // under one `unassigned-membership` per flow, view, and acceptance.
        if (productId.trim() !== "") declaredProductIds.add(productId);
      }

      // `productWebFormats` would silently read this as [], so say so: the
      // author declared formats a platform-less product cannot show.
      if (
        Array.isArray(product.web_formats) &&
        product.web_formats.length > 0 &&
        !(Array.isArray(product.platforms) && (product.platforms as unknown[]).includes("web"))
      ) {
        warn(
          `${path}.web_formats`,
          "product-web-formats-without-web",
          `Product "${productId}" declares web_formats but its platforms do not include "web" — they are ignored`,
        );
      }

      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(productId)) {
        warn(`${path}.id`, "product-invalid-id", `Product id "${productId}" is not kebab-case`);
      }
    });
  }

  const hasProducts = declaredProductIds.size > 0;

  // `acceptanceId → covers targets`, built once and read twice: the unassigned
  // rule asks only whether an acceptance covers anything, the span rule needs
  // the targets. A covers edge with a non-string endpoint is left out of both —
  // it is already a shape error, and an anchor that cannot be resolved is no
  // evidence that an acceptance derives its membership from somewhere.
  const anchorsByAcceptance = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.edge_type !== "covers") continue;
    const source = typeof edge.source_id === "string" ? edge.source_id : undefined;
    const target = typeof edge.target_id === "string" ? edge.target_id : undefined;
    if (source === undefined || target === undefined) continue;
    const list = anchorsByAcceptance.get(source) ?? [];
    list.push(target);
    anchorsByAcceptance.set(source, list);
  }

  const menuByProduct = new Map<string, Set<string>>();
  const formatMenuByProduct = new Map<string, Set<string>>();
  if (hasProducts) {
    for (const definition of resolveProducts({ metadata: projectMetadata })) {
      formatMenuByProduct.set(definition.id, new Set<string>(productWebFormats(definition)));
      menuByProduct.set(
        definition.id,
        new Set<string>(Array.isArray(definition.platforms) ? (definition.platforms as string[]) : []),
      );
    }
  }

  const productByNodeId = new Map<string, string>();
  const indexByNodeId = new Map<string, number>();

  // This loop runs whether or not the project declares products. Membership
  // stored on a species that *derives* it, and membership naming a product that
  // does not exist, are local authoring mistakes in any project — the same
  // reasoning that leaves `gherkin-species` / `values-species` above ungated,
  // and the motivating case is exactly the author who wrote `metadata.product`
  // on a few nodes before adding `project.metadata.products`. Only the two
  // "unassigned" rules need a declared product to mean anything.
  nodes.forEach((node, index) => {
    const nodeId = typeof node.id === "string" ? node.id : `#${index}`;
    const species = node.species as string | undefined;
    const base = `nodes[${index}]`;
    indexByNodeId.set(nodeId, index);
    const metadata = (node.metadata ?? {}) as Record<string, unknown>;
    const membership = typeof metadata.product === "string" ? metadata.product : undefined;
    const storesMembership =
      species !== undefined && (PRODUCT_MEMBERSHIP_SPECIES as readonly string[]).includes(species);

    if (membership !== undefined && !storesMembership) {
      // `storesMembership` inverts a three-species allowlist, so "not a
      // flow/view/acceptance" also catches a missing or bogus species (already
      // a `valid-species` error). Name the species only when it is a real one.
      // Decisions, stakes and options are not consumed by anything, so
      // "derived from consumers" would be false for them: they store no product
      // and show under every scope.
      const detail =
        species === "decision" || species === "stake" || species === "option"
          ? `${species} nodes store no product membership (they show under every product scope)`
          : SPECIES_IDS.includes(species as SpeciesId)
            ? `${species} membership is derived from consumers and must not be stored`
            : "metadata.product is only meaningful on flow, view, and acceptance nodes";
      warn(`${base}.metadata.product`, "product-membership-wrong-species", `Node ${nodeId}: ${detail}`);
      return;
    }

    if (!storesMembership) return;

    if (membership === undefined) {
      // Nothing to say about assignment until the project declares products.
      if (!hasProducts) return;
      if (species === "acceptance") {
        // An acceptance that covers something derives its membership from the
        // anchor, so only an anchorless one is genuinely unassigned.
        if (!anchorsByAcceptance.has(nodeId)) {
          warn(
            `${base}.metadata.product`,
            "acceptance-product-unassigned",
            `Acceptance ${nodeId} covers nothing and names no product — it will show only under "All products"`,
          );
        }
      } else {
        warn(
          `${base}.metadata.product`,
          "unassigned-membership",
          `Node ${nodeId}: no product membership — it will show only under "All products"`,
        );
      }
      return;
    }

    productByNodeId.set(nodeId, membership);

    if (!declaredProductIds.has(membership)) {
      warn(
        `${base}.metadata.product`,
        "product-unknown-reference",
        `Node ${nodeId}: product "${membership}" is not declared on the project`,
      );
      return;
    }

    const menu = menuByProduct.get(membership);
    const nodePlatforms = Array.isArray(node.platforms) ? (node.platforms as unknown[]) : [];
    if (menu) {
      for (const platform of nodePlatforms) {
        if (typeof platform === "string" && !menu.has(platform)) {
          warn(
            `${base}.platforms`,
            "product-platform-not-in-menu",
            `Node ${nodeId}: platform "${platform}" is not in product "${membership}"'s menu`,
          );
        }
      }
    }

    // A format shot outside the product's format menu is hidden, not lost —
    // the same degrade-don't-fail stance as the platform menu above.
    const formatMenu = formatMenuByProduct.get(membership);
    const formatShots = metadata.webFormatScreenshots;
    if (formatMenu && typeof formatShots === "object" && formatShots !== null && !Array.isArray(formatShots)) {
      for (const [format, value] of Object.entries(formatShots)) {
        if (typeof value === "string" && !formatMenu.has(format)) {
          warn(
            `${base}.metadata.webFormatScreenshots`,
            "screenshot-format-not-in-menu",
            `Node ${nodeId}: holds a "${format}" screenshot, which is not in product "${membership}"'s web formats`,
          );
        }
      }
    }
  });

  // An acceptance whose covers anchors span two products (RFC decision 3). Left
  // inside the gate: with nothing declared, every anchor already reported
  // `product-unknown-reference` and a span finding would only repeat it.
  if (hasProducts) {
    for (const [acceptanceId, anchors] of anchorsByAcceptance) {
      // A dangling source is already a `dangling-edge` error; without a node
      // index there is no honest path to hang this warning on, so skip it.
      const acceptanceIndex = indexByNodeId.get(acceptanceId);
      if (acceptanceIndex === undefined) continue;
      const spanned = new Set(anchors.map((id) => productByNodeId.get(id)).filter((id): id is string => Boolean(id)));
      if (spanned.size > 1) {
        warn(
          `nodes[${acceptanceIndex}].metadata.product`,
          "acceptance-covers-span-products",
          `Acceptance ${acceptanceId} covers anchors in ${[...spanned].sort().join(" and ")} — statuses may conflate products`,
        );
      }
    }
  }

  // --- Edge checks ---
  const edgeIds = new Set<string>();
  const edgeSignatures = new Set<string>();
  const composesSet = new Set<string>();

  edges.forEach((edge, j) => {
    const base = `edges[${j}]`;
    const edgeId = edge.id as string;
    const sourceId = edge.source_id as string;
    const targetId = edge.target_id as string;
    const edgeType = edge.edge_type as string;

    if (edgeIds.has(edgeId)) {
      error(`${base}.id`, "duplicate-edge-id", `Duplicate edge ID: ${edgeId}`);
    }
    edgeIds.add(edgeId);

    // Edge ID naming convention: e-{source_id}-{target_id}. A mismatch usually
    // means an id went stale after a node rename (source/target was repointed
    // but the edge id was not updated).
    const expectedEdgeId = `e-${sourceId}-${targetId}`;
    if (edgeId !== expectedEdgeId) {
      warn(
        `${base}.id`,
        "edge-id-convention",
        `Edge ${edgeId}: id does not match convention "${expectedEdgeId}" (stale after a rename?)`,
      );
    }

    // Duplicate relationship (same source, target, and type)
    const signature = `${sourceId}->${targetId}:${edgeType}`;
    if (edgeSignatures.has(signature)) {
      warn(`${base}`, "duplicate-edge-relationship", `Duplicate edge relationship: ${signature}`);
    }
    edgeSignatures.add(signature);

    if (edge.project_id !== project.id) {
      error(`${base}.project_id`, "project-id-match", `Edge ${edgeId}: project_id does not match project.id`);
    }

    if (!nodeIds.has(sourceId)) {
      error(`${base}.source_id`, "dangling-edge", `Edge ${edgeId}: source_id "${sourceId}" not found in nodes`);
    }
    if (!nodeIds.has(targetId)) {
      error(`${base}.target_id`, "dangling-edge", `Edge ${edgeId}: target_id "${targetId}" not found in nodes`);
    }

    if (!EDGE_TYPE_IDS.includes(edgeType as EdgeTypeId)) {
      error(`${base}.edge_type`, "valid-edge-type", `Edge ${edgeId}: invalid edge_type "${edgeType}"`);
    }

    // Check edge type semantics
    const sourceNode = nodeMap.get(sourceId);
    const targetNode = nodeMap.get(targetId);
    const semantics = VALID_EDGE_SEMANTICS[edgeType as EdgeTypeId];
    if (sourceNode && targetNode && semantics) {
      const isValid = semantics.some(([s, t]) => s === sourceNode.species && t === targetNode.species);
      if (!isValid) {
        error(
          `${base}.edge_type`,
          "edge-semantics",
          `Edge ${edgeId}: "${edgeType}" not valid from ${sourceNode.species} to ${targetNode.species}`,
        );
      }
    }

    if (edgeType === "composes") {
      composesSet.add(`${sourceId}->${targetId}`);
    }
  });

  // --- Stake rules (docs/rfcs/stake-architecture.md). Warnings only: a
  // hand-edited bundle must never brick on a stake. ---
  const concernsSources = new Set<string>();
  for (const edge of edges) {
    if (edge.edge_type === "concerns" && typeof edge.source_id === "string") concernsSources.add(edge.source_id);
  }
  nodes.forEach((node, index) => {
    const nodeId = typeof node.id === "string" ? node.id : `#${index}`;
    const species = node.species as string | undefined;
    const base = `nodes[${index}]`;
    const stakeMd = (node.metadata ?? {}) as Record<string, unknown>;

    if (species !== "stake") {
      for (const field of [
        "stake_species",
        "provenance",
        "catalog",
        "evidence",
        "felt",
        "matters",
        "frequency",
        "reverify_every_days",
        "verified_criterion_version",
      ]) {
        if (stakeMd[field] !== undefined) {
          warn(
            `${base}.metadata.${field}`,
            "stake-species-wrong-species",
            `${field} is meaningful on stake nodes only; "${nodeId}" is a ${species}.`,
          );
        }
      }
      return;
    }

    const stakeNode = { metadata: node.metadata as NodeMetadata | undefined };
    const stakeSpecies = stakeSpeciesOf(stakeNode);
    if (stakeSpecies === undefined) {
      warn(
        `${base}.metadata.stake_species`,
        "stake-species-missing",
        `Stake ${nodeId}: metadata.stake_species is missing (bug, friction, need, requirement, risk or defect)`,
      );
    }

    if (!(STAKE_LIFECYCLE_STATUSES as readonly string[]).includes(node.status as string)) {
      warn(
        `${base}.status`,
        "stake-lifecycle",
        `Stake ${nodeId}: status "${node.status}" is not stored on a stake (idea, discovery or archived only; every other state is derived)`,
      );
    }

    if (
      stakeSpecies !== undefined &&
      stakeProvenanceOf(stakeNode) === "anticipated" &&
      !(ANTICIPATED_STAKE_SPECIES as readonly string[]).includes(stakeSpecies)
    ) {
      warn(
        `${base}.metadata.provenance`,
        "stake-anticipated-species",
        `Stake ${nodeId}: an anticipated stake cannot be a ${stakeSpecies} (nothing exists yet to have one) — reroute it as a need`,
      );
    }

    const catalog = stakeCatalogOf(stakeNode);
    if (catalog && stakeSpecies !== undefined) {
      const quality = (QUALITY_STAKE_SPECIES as readonly string[]).includes(stakeSpecies);
      const userFacing = (USER_FACING_STAKE_SPECIES as readonly string[]).includes(stakeSpecies);
      if ((quality && catalog.source === "values") || (userFacing && catalog.source === "kritik")) {
        warn(
          `${base}.metadata.catalog`,
          "stake-catalog-mismatch",
          `Stake ${nodeId}: a ${stakeSpecies} links to ${quality ? "a Kritik criterion" : "a value of the pyramid"}, not ${catalog.source}`,
        );
      }
    }
    if (catalog && catalog.source === "values" && !VALUE_IDS.includes(catalog.id as ValueId)) {
      warn(
        `${base}.metadata.catalog`,
        "stake-catalog-unknown-value",
        `Stake ${nodeId}: catalog value "${catalog.id}" is not a value of the pyramid`,
      );
    }

    // Felt, matters and frequency are about a person's experience: the user-facing species only (RFC § 6).
    // A requirement, risk or defect is read against a Kritik criterion's criticality, never these.
    if (stakeSpecies !== undefined && (QUALITY_STAKE_SPECIES as readonly string[]).includes(stakeSpecies)) {
      for (const field of ["felt", "matters", "frequency"] as const) {
        if (stakeMd[field] !== undefined) {
          warn(
            `${base}.metadata.${field}`,
            "stake-evaluation-quality-species",
            `Stake ${nodeId}: ${field} is for bugs, frictions and needs; a ${stakeSpecies} is read against a Kritik criterion's criticality`,
          );
        }
      }
    }
    if (stakeSpecies === "bug" && stakeMd.felt !== undefined && stakeMd.felt !== "expected") {
      warn(
        `${base}.metadata.felt`,
        "stake-bug-felt",
        `Stake ${nodeId}: a bug is always felt as expected (a must-be), not ${JSON.stringify(stakeMd.felt)}`,
      );
    }

    // The two stored inputs of the proof (RFC § 14.4). Shape first; the link check only for a well-formed version.
    if (stakeMd.reverify_every_days !== undefined) {
      const days = stakeMd.reverify_every_days;
      if (typeof days !== "number" || !Number.isFinite(days) || days <= 0) {
        warn(
          `${base}.metadata.reverify_every_days`,
          "stake-reverify-invalid",
          `Stake ${nodeId}: reverify_every_days must be a positive number of days, not ${JSON.stringify(days)}`,
        );
      }
    }
    if (stakeMd.verified_criterion_version !== undefined) {
      const version = stakeMd.verified_criterion_version;
      if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
        warn(
          `${base}.metadata.verified_criterion_version`,
          "stake-criterion-version-invalid",
          `Stake ${nodeId}: verified_criterion_version must be a positive integer, not ${JSON.stringify(version)}`,
        );
      } else if (catalog?.source !== "kritik") {
        warn(
          `${base}.metadata.verified_criterion_version`,
          "stake-criterion-version-unlinked",
          `Stake ${nodeId}: verified_criterion_version names a Kritik criterion version, but the stake has no Kritik catalog link`,
        );
      }
    }

    if (!concernsSources.has(nodeId)) {
      warn(
        `${base}`,
        "stake-unanchored",
        `Stake ${nodeId}: no outgoing concerns edge — anchor it to the flow, view, data model or endpoint it is about`,
      );
    }
  });

  // --- Option rules (docs/rfcs/stake-architecture.md § 14). Warnings only:
  // a hand-edited bundle must never brick on an option or a decision's links. ---
  {
    const speciesById = new Map<string, string | undefined>();
    const nodeById = new Map<string, (typeof nodes)[number]>();
    nodes.forEach((node) => {
      if (typeof node.id === "string") {
        speciesById.set(node.id, node.species as string | undefined);
        nodeById.set(node.id, node);
      }
    });
    // Targets of one edge type from each source, in edge order, narrowed to a
    // target species and kept distinct.
    const targetsOf = (edgeType: string, targetSpecies: string): Map<string, string[]> => {
      const out = new Map<string, string[]>();
      for (const edge of edges) {
        if (edge.edge_type !== edgeType) continue;
        const from = edge.source_id;
        const to = edge.target_id;
        if (typeof from !== "string" || typeof to !== "string") continue;
        if (speciesById.get(to) !== targetSpecies) continue;
        const list = out.get(from) ?? [];
        if (!list.includes(to)) list.push(to);
        out.set(from, list);
      }
      return out;
    };
    const stakesAddressed = targetsOf("addresses", "stake");
    const stakesImpacted = targetsOf("impacts", "stake");
    const optionsGenerated = targetsOf("generates", "option");

    // A decision's weight on a stake counts only while it is in force.
    const decisionsInForce = new Map<string, string[]>();
    for (const [decisionId, stakeIds] of stakesImpacted) {
      const decision = nodeById.get(decisionId);
      if (!decision || decision.species !== "decision") continue;
      const status = decisionStatusOf({ metadata: decision.metadata as NodeMetadata | undefined });
      if (status !== "approved" && status !== "enacted") continue;
      for (const stakeId of stakeIds) {
        const list = decisionsInForce.get(stakeId) ?? [];
        list.push(decisionId);
        decisionsInForce.set(stakeId, list);
      }
    }

    nodes.forEach((node, index) => {
      const nodeId = typeof node.id === "string" ? node.id : `#${index}`;
      const species = node.species as string | undefined;
      const base = `nodes[${index}]`;
      const md = (node.metadata ?? {}) as Record<string, unknown>;

      if (species !== "option" && md.suggested_by !== undefined) {
        warn(
          `${base}.metadata.suggested_by`,
          "option-field-wrong-species",
          `suggested_by is meaningful on option nodes only; "${nodeId}" is a ${species}.`,
        );
      }
      if (species !== "decision" && md.closed_options !== undefined) {
        warn(
          `${base}.metadata.closed_options`,
          "option-field-wrong-species",
          `closed_options is meaningful on decision nodes only; "${nodeId}" is a ${species}.`,
        );
      }

      if (species === "option") {
        if (!(OPTION_LIFECYCLE_STATUSES as readonly string[]).includes(node.status as string)) {
          warn(
            `${base}.status`,
            "option-lifecycle",
            `Option ${nodeId}: status "${node.status}" is not stored on an option (idea, discovery or archived only; selected and closed are read from its decision)`,
          );
        }
        const addressed = stakesAddressed.get(nodeId) ?? [];
        if (addressed.length === 0) {
          warn(
            `${base}`,
            "option-unaddressed",
            `Option ${nodeId}: no outgoing addresses edge to a stake — an option never exists without the stake it addresses`,
          );
        }
        const answerTypes = new Set<string>();
        for (const stakeId of addressed) {
          const stakeSpecies = stakeSpeciesOf({ metadata: nodeById.get(stakeId)?.metadata as NodeMetadata | undefined });
          if (stakeSpecies !== undefined) answerTypes.add(ANSWER_TYPE_FOR_STAKE_SPECIES[stakeSpecies]);
        }
        if (answerTypes.size > 1) {
          warn(
            `${base}`,
            "option-mixed-answer-types",
            `Option ${nodeId}: addresses stakes that ask for different answers (${[...answerTypes].join(", ")}) — split it into one option per answer type`,
          );
        }
        return;
      }

      if (species === "decision") {
        const impacted = stakesImpacted.get(nodeId) ?? [];
        const generated = optionsGenerated.get(nodeId) ?? [];
        if (impacted.length > 1) {
          warn(
            `${base}`,
            "decision-multiple-stakes",
            `Decision ${nodeId}: impacts ${impacted.length} stakes (${impacted.join(", ")}) — a decision settles one stake`,
          );
        }
        if (generated.length > 1) {
          warn(
            `${base}`,
            "decision-multiple-options",
            `Decision ${nodeId}: generates ${generated.length} options (${generated.join(", ")}) — a decision selects one option; the others go in closed_options`,
          );
        }
        if (impacted.length > 0) {
          for (const optionId of generated) {
            const addressed = stakesAddressed.get(optionId) ?? [];
            if (!impacted.some((stakeId) => addressed.includes(stakeId))) {
              warn(
                `${base}`,
                "decision-option-not-addressing",
                `Decision ${nodeId}: generates option ${optionId}, which does not address the stake the decision impacts (${impacted.join(", ")})`,
              );
            }
          }
        }
        const closed = md.closed_options;
        if (Array.isArray(closed)) {
          closed.forEach((entry: unknown, i: number) => {
            const optionId =
              typeof entry === "object" && entry !== null ? (entry as { option_id?: unknown }).option_id : undefined;
            if (typeof optionId !== "string" || speciesById.get(optionId) !== "option") {
              warn(
                `${base}.metadata.closed_options[${i}].option_id`,
                "decision-closed-option-unknown",
                `Decision ${nodeId}: closed_options[${i}] names ${typeof optionId === "string" ? `"${optionId}"` : "no option id"}, which is not an option in this bundle`,
              );
            }
          });
        }
        return;
      }

      if (species === "stake") {
        const inForce = decisionsInForce.get(nodeId) ?? [];
        if (inForce.length > 1) {
          warn(
            `${base}`,
            "stake-multiple-decisions",
            `Stake ${nodeId}: ${inForce.length} approved or enacted decisions impact it (${inForce.join(", ")}) — supersede the earlier one`,
          );
        }
      }
    });
  }

  // --- Playlist entry shape checks ---
  // The ref walks below only follow the refs they recognise, so a junction case
  // written as `{label, view_id}` instead of `{label, entries: [...]}` reads as
  // having no refs and passes silently — while the hosted validator, which
  // parses against the zod schemas in ./playlist, refuses the whole bundle
  // ("expected array, received undefined"). A local gate that is weaker than
  // the landing gate is worse than no gate, because every wave of a bootstrap
  // run is then measured against the wrong bar. These rules close that parity
  // gap, and name the field path the server's message omits.
  const PLAYLIST_ENTRY_TYPES = ["view", "flow", "condition", "junction"];
  const checkPlaylistShape = (entries: unknown, flowId: string, path: string, depth = 0): void => {
    if (depth > 50) return; // the ref walk reports `playlist-depth` for this
    if (!Array.isArray(entries)) {
      error(path, "playlist-entry-shape", `Flow ${flowId}: ${path} must be an array of playlist entries`);
      return;
    }
    entries.forEach((raw, i) => {
      const p = `${path}[${i}]`;
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        error(p, "playlist-entry-shape", `Flow ${flowId}: ${p} must be a playlist entry object`);
        return;
      }
      const entry = raw as Record<string, unknown>;
      const type = entry.type;
      if (typeof type !== "string" || !PLAYLIST_ENTRY_TYPES.includes(type)) {
        error(
          `${p}.type`,
          "playlist-entry-shape",
          `Flow ${flowId}: ${p}.type must be one of ${PLAYLIST_ENTRY_TYPES.join(", ")} (got ${JSON.stringify(type)})`,
        );
        return;
      }
      if (type === "view") {
        if (typeof entry.view_id !== "string") {
          error(`${p}.view_id`, "playlist-entry-shape", `Flow ${flowId}: ${p} is a view entry with no view_id string`);
        }
      } else if (type === "flow") {
        if (typeof entry.flow_id !== "string") {
          error(`${p}.flow_id`, "playlist-entry-shape", `Flow ${flowId}: ${p} is a flow entry with no flow_id string`);
        }
      } else if (type === "condition") {
        if (typeof entry.label !== "string") {
          error(`${p}.label`, "playlist-entry-shape", `Flow ${flowId}: ${p} is a condition with no label string`);
        }
        for (const branch of ["if_true", "if_false"] as const) {
          if (!Array.isArray(entry[branch])) {
            error(
              `${p}.${branch}`,
              "playlist-entry-shape",
              `Flow ${flowId}: ${p}.${branch} must be an array of playlist entries (both branches are required, use [] for an empty one)`,
            );
          } else {
            checkPlaylistShape(entry[branch], flowId, `${p}.${branch}`, depth + 1);
          }
        }
      } else {
        if (typeof entry.label !== "string") {
          error(`${p}.label`, "playlist-entry-shape", `Flow ${flowId}: ${p} is a junction with no label string`);
        }
        if (!Array.isArray(entry.cases)) {
          error(`${p}.cases`, "playlist-entry-shape", `Flow ${flowId}: ${p}.cases must be an array of junction cases`);
          return;
        }
        entry.cases.forEach((rawCase, j) => {
          const cp = `${p}.cases[${j}]`;
          if (typeof rawCase !== "object" || rawCase === null || Array.isArray(rawCase)) {
            error(cp, "playlist-entry-shape", `Flow ${flowId}: ${cp} must be a junction case object`);
            return;
          }
          const branch = rawCase as Record<string, unknown>;
          if (typeof branch.label !== "string") {
            error(`${cp}.label`, "playlist-entry-shape", `Flow ${flowId}: ${cp} has no label string`);
          }
          if (!Array.isArray(branch.entries)) {
            error(
              `${cp}.entries`,
              "playlist-entry-shape",
              `Flow ${flowId}: ${cp}.entries must be an array of playlist entries — a junction case holds its own entries, not a bare view_id/flow_id`,
            );
          } else {
            checkPlaylistShape(branch.entries, flowId, `${cp}.entries`, depth + 1);
          }
        });
      }
    });
  };

  nodes.forEach((node, i) => {
    const md = node.metadata as { playlist?: { entries?: PlaylistEntry[] } } | undefined;
    if (node.species === "flow" && md?.playlist?.entries) {
      checkPlaylistShape(md.playlist.entries, node.id as string, `nodes[${i}].metadata.playlist.entries`);
    }
  });

  // --- Playlist reference checks ---
  const collectPlaylistRefs = (entries: PlaylistEntry[], flowId: string, path: string, depth = 0): string[] => {
    if (depth > 50) {
      error(path, "playlist-depth", `Flow ${flowId}: playlist nesting too deep (possible cycle)`);
      return [];
    }
    const refs: string[] = [];
    if (!Array.isArray(entries)) return refs;
    for (const entry of entries) {
      // Shape is reported separately above; the ref walk stays tolerant so one
      // malformed entry never aborts the rest of the rule set.
      if (typeof entry !== "object" || entry === null) continue;
      if (entry.type === "view") {
        if (!nodeIds.has(entry.view_id)) {
          error(path, "playlist-ref-exists", `Flow ${flowId}: playlist references non-existent view "${entry.view_id}"`);
        }
        refs.push(entry.view_id);
      } else if (entry.type === "flow") {
        if (!nodeIds.has(entry.flow_id)) {
          error(path, "playlist-ref-exists", `Flow ${flowId}: playlist references non-existent flow "${entry.flow_id}"`);
        }
        if (entry.flow_id === flowId) {
          error(path, "playlist-self-cycle", `Flow ${flowId}: playlist contains itself (direct cycle)`);
        }
        refs.push(entry.flow_id);
      } else if (entry.type === "condition") {
        if (entry.if_true) refs.push(...collectPlaylistRefs(entry.if_true, flowId, path, depth + 1));
        if (entry.if_false) refs.push(...collectPlaylistRefs(entry.if_false, flowId, path, depth + 1));
      } else if (entry.type === "junction") {
        if (entry.cases) {
          for (const c of entry.cases) {
            refs.push(...collectPlaylistRefs(c.entries || [], flowId, path, depth + 1));
          }
        }
      }
    }
    return refs;
  };

  nodes.forEach((node, i) => {
    const md = node.metadata as { playlist?: { entries?: PlaylistEntry[] } } | undefined;
    if (node.species === "flow" && md?.playlist?.entries) {
      const path = `nodes[${i}].metadata.playlist`;
      const nodeId = node.id as string;
      const refs = collectPlaylistRefs(md.playlist.entries, nodeId, path);
      for (const ref of refs) {
        if (!composesSet.has(`${nodeId}->${ref}`)) {
          error(
            path,
            "playlist-composes-coherence",
            `Flow ${nodeId}: playlist references "${ref}" but no composes edge exists`,
          );
        }
      }
    }
  });

  // --- Cycle detection in flows ---
  const flowGraph = new Map<string, string[]>();
  const flowPath = new Map<string, string>();
  nodes.forEach((node, i) => {
    const md = node.metadata as { playlist?: { entries?: PlaylistEntry[] } } | undefined;
    if (node.species === "flow" && md?.playlist?.entries) {
      const nodeId = node.id as string;
      const subFlows: string[] = [];
      const findSubFlows = (entries: PlaylistEntry[]) => {
        if (!Array.isArray(entries)) return;
        for (const e of entries) {
          if (typeof e !== "object" || e === null) continue;
          if (e.type === "flow") subFlows.push(e.flow_id);
          if (e.type === "condition") {
            if (e.if_true) findSubFlows(e.if_true);
            if (e.if_false) findSubFlows(e.if_false);
          }
          if (e.type === "junction" && e.cases) {
            for (const c of e.cases) findSubFlows(c.entries || []);
          }
        }
      };
      findSubFlows(md.playlist.entries);
      flowGraph.set(nodeId, subFlows);
      flowPath.set(nodeId, `nodes[${i}].metadata.playlist`);
    }
  });

  const visited = new Set<string>();
  const inStack = new Set<string>();
  const dfs = (id: string): boolean => {
    if (inStack.has(id)) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    inStack.add(id);
    for (const child of flowGraph.get(id) || []) {
      if (dfs(child)) {
        error(flowPath.get(id) ?? "", "flow-cycle", `Cycle detected: flow "${id}" -> "${child}"`);
        return true;
      }
    }
    inStack.delete(id);
    return false;
  };
  for (const id of flowGraph.keys()) {
    dfs(id);
  }

  // --- Kritik quality section (docs/rfcs/kritik.md § 4.5) ---
  // Warning severity only, like stored maps and products above, and for the
  // same reason: a quality section is authored by an audit run and edited by
  // hand between them. A retired criterion, a surface dropped from the profile,
  // a pack pinned as a sidecar rather than embedded — all of them are ordinary
  // states of a living audit, and none may fail an import or a CI gate. Every
  // projection already degrades safely: an unresolvable criterion lands in no
  // cell, an unknown surface renders no column.
  const quality = (bundle as { quality?: unknown }).quality;
  if (typeof quality === "object" && quality !== null && !Array.isArray(quality)) {
    const section = quality as Record<string, unknown>;
    const assessments = Array.isArray(section.assessments) ? section.assessments : [];
    const qualityFindings = Array.isArray(section.findings) ? section.findings : [];

    const profile = typeof section.profile === "object" && section.profile !== null ? (section.profile as Record<string, unknown>) : undefined;
    const declaredSurfaces = new Set<string>();
    if (Array.isArray(profile?.surfaces)) {
      (profile.surfaces as unknown[]).forEach((entry, index) => {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return;
        const surface = entry as Record<string, unknown>;
        const surfaceId = typeof surface.id === "string" ? surface.id : undefined;
        if (surfaceId === undefined || surfaceId.trim() === "") return;
        if (declaredSurfaces.has(surfaceId)) {
          warn(`quality.profile.surfaces[${index}].id`, "quality-duplicate-surface", `Duplicate surface id "${surfaceId}" — the first wins`);
        }
        declaredSurfaces.add(surfaceId);
      });
    }
    if (declaredSurfaces.size === 0 && (assessments.length > 0 || qualityFindings.length > 0)) {
      warn(
        "quality.profile.surfaces",
        "quality-no-surfaces",
        "Quality data is stored but the profile declares no surfaces — the matrix falls back to the surfaces the assessments name",
      );
    }

    // The pinned pack: embedded, or a sidecar the bundle cannot see. Without it
    // no criterion id resolves to a domain or a weight, so the whole matrix
    // collapses to the synthesized fallback — worth saying once, not per row.
    const library = typeof section.library === "object" && section.library !== null ? (section.library as Record<string, unknown>) : undefined;
    const knownCriteria = new Set<string>();
    const retiredCriteria = new Map<string, string>();
    if (Array.isArray(library?.criteria)) {
      for (const entry of library.criteria as unknown[]) {
        if (typeof entry !== "object" || entry === null) continue;
        const criterion = entry as Record<string, unknown>;
        if (typeof criterion.id !== "string") continue;
        knownCriteria.add(criterion.id);
        if (typeof criterion.superseded_by === "string" && criterion.superseded_by !== "") {
          retiredCriteria.set(criterion.id, criterion.superseded_by);
        }
      }
    } else if (assessments.length > 0 || qualityFindings.length > 0) {
      warn(
        "quality.library",
        "quality-library-missing",
        "No criteria pack is embedded — criterion ids cannot be resolved to domains or weights; the matrix uses a synthesized library",
      );
    }

    if (typeof section.framework_version !== "string" || section.framework_version === "") {
      warn("quality.framework_version", "quality-framework-version-missing", "Quality section has no framework_version — scores are not comparable across audits without one");
    }

    /** Both rows carry `criterion_id` + `surface`; check them once, blame the right path. */
    const checkRowRefs = (row: Record<string, unknown>, path: string, label: string) => {
      const criterionId = typeof row.criterion_id === "string" ? row.criterion_id : undefined;
      if (criterionId !== undefined && knownCriteria.size > 0 && !knownCriteria.has(criterionId)) {
        warn(`${path}.criterion_id`, "quality-unknown-criterion", `${label}: criterion "${criterionId}" is not in the pinned library`);
      }
      const supersededBy = criterionId !== undefined ? retiredCriteria.get(criterionId) : undefined;
      if (supersededBy !== undefined) {
        warn(`${path}.criterion_id`, "quality-retired-criterion", `${label}: criterion "${criterionId}" is retired — superseded by "${supersededBy}"`);
      }
      const surface = typeof row.surface === "string" ? row.surface : undefined;
      // `cross-surface` is the reserved contract lens (SPEC § 6.4): a finding
      // that belongs to the seam between two clients rather than to either of
      // them. A project never declares it, so it must not read as undeclared.
      if (surface !== undefined && surface !== CROSS_SURFACE_ID && declaredSurfaces.size > 0 && !declaredSurfaces.has(surface)) {
        warn(`${path}.surface`, "quality-unknown-surface", `${label}: surface "${surface}" is not declared in the profile`);
      }
    };

    // Latest per (criterion × surface) is the section's stated invariant — the
    // history lives in the journal, so a second row for one cell is not extra
    // history, it is an ambiguous score.
    const seenCells = new Set<string>();
    assessments.forEach((entry, index) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return;
      const assessment = entry as Record<string, unknown>;
      const path = `quality.assessments[${index}]`;
      const label = `Assessment ${index}`;
      checkRowRefs(assessment, path, label);

      const level = assessment.level;
      if (typeof level !== "number" || !Number.isInteger(level) || level < 0 || level > 4) {
        warn(`${path}.level`, "quality-level-range", `${label}: level must be an integer 0-4 (N/A is the absence of the row, not a level)`);
      }
      if (assessment.surface === CROSS_SURFACE_ID) {
        warn(`${path}.surface`, "quality-cross-surface-assessment", `${label}: "${CROSS_SURFACE_ID}" is a findings-only lens — it carries no matrix column, so this score would render nowhere`);
      }
      if (typeof assessment.evidence !== "string" || assessment.evidence.trim() === "") {
        warn(`${path}.evidence`, "quality-assessment-no-evidence", `${label}: scored with no evidence — a score without a citation is an opinion, not an assessment`);
      }

      const criterionId = typeof assessment.criterion_id === "string" ? assessment.criterion_id : undefined;
      const surface = typeof assessment.surface === "string" ? assessment.surface : undefined;
      if (criterionId !== undefined && surface !== undefined) {
        const cell = `${criterionId}\u0000${surface}`;
        if (seenCells.has(cell)) {
          warn(`${path}`, "quality-duplicate-assessment", `${label}: a second score for (${criterionId} x ${surface}) — the section stores latest-per-cell, so this cell is ambiguous`);
        }
        seenCells.add(cell);
      }
    });

    const seenFindingIds = new Set<string>();
    qualityFindings.forEach((entry, index) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return;
      const finding = entry as Record<string, unknown>;
      const path = `quality.findings[${index}]`;
      const label = `Finding ${index}`;
      checkRowRefs(finding, path, label);

      const findingId = typeof finding.id === "string" ? finding.id : undefined;
      if (findingId !== undefined) {
        if (seenFindingIds.has(findingId)) {
          warn(`${path}.id`, "quality-duplicate-finding-id", `Duplicate finding id "${findingId}"`);
        }
        seenFindingIds.add(findingId);
      }

      for (const field of ["impact", "likelihood"] as const) {
        const value = finding[field];
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 5) {
          warn(`${path}.${field}`, "quality-risk-range", `${label}: ${field} must be an integer 1-5 — severity is derived from impact x likelihood`);
        }
      }
      // Storing a derived value is how a matrix starts disagreeing with itself.
      for (const derived of ["severity", "priority"] as const) {
        if (derived in finding) {
          warn(`${path}.${derived}`, "quality-derived-field-stored", `${label}: ${derived} is derived from impact, likelihood and cost — storing it lets it drift from the numbers behind it`);
        }
      }
      if (finding.status === "accepted-risk" && (typeof finding.detail !== "string" || finding.detail.trim() === "")) {
        warn(`${path}.detail`, "quality-accepted-risk-no-note", `${label}: accepted-risk with no note — an accepted risk is a decision and reads like one`);
      }
    });

    // A `finding.resolved` for something never opened means the journal and the
    // section disagree about what was ever wrong.
    const openedInJournal = new Set<string>();
    const journalEvents = Array.isArray((bundle as { journal?: unknown }).journal) ? ((bundle as { journal?: unknown[] }).journal as unknown[]) : [];
    journalEvents.forEach((entry) => {
      if (typeof entry !== "object" || entry === null) return;
      const event = entry as Record<string, unknown>;
      if (event.type === "quality.finding.opened" && typeof event.finding_id === "string") openedInJournal.add(event.finding_id);
    });
    journalEvents.forEach((entry, index) => {
      if (typeof entry !== "object" || entry === null) return;
      const event = entry as Record<string, unknown>;
      const type = typeof event.type === "string" ? event.type : "";
      if (!type.startsWith("quality.")) return;
      // Score authority (RFC § 8.2): a trend is only filterable by assessor kind
      // if every writer says who it was. A warning, never a gate — history is
      // never rewritten, so pre-decision events must still parse.
      if (typeof event.actor !== "string" || event.actor.trim() === "") {
        warn(`journal[${index}].actor`, "quality-event-no-actor", `Journal event ${index}: ${type} has no actor — human, agent and CI scores become indistinguishable`);
      }
      if (type === "quality.finding.resolved" && typeof event.finding_id === "string") {
        if (!openedInJournal.has(event.finding_id) && !seenFindingIds.has(event.finding_id)) {
          warn(
            `journal[${index}].finding_id`,
            "quality-resolved-never-opened",
            `Journal event ${index}: resolves finding "${event.finding_id}", which no quality.finding.opened event or stored finding ever declared`,
          );
        }
      }
      // The accepted event is a decision on a finding the same way resolved is
      // a close on one, so it earns the same orphan check: a decision on a
      // finding nothing ever declared is a decision about nothing.
      if (type === "quality.finding.accepted" && typeof event.finding_id === "string") {
        if (!openedInJournal.has(event.finding_id) && !seenFindingIds.has(event.finding_id)) {
          warn(
            `journal[${index}].finding_id`,
            "quality-accepted-never-opened",
            `Journal event ${index}: accepts finding "${event.finding_id}", which no quality.finding.opened event or stored finding ever declared`,
          );
        }
      }
    });
  }

  // --- Weighing section (docs/rfcs/weighing.md) ---
  // Warning severity only, for the reason the Kritik block above gives: the
  // section is written by scorers and edited by hand between them. Runs when a
  // section is carried OR a `weighing.*` event is embedded, because an event
  // with no actor is a finding with no section behind it.
  const weighing = (bundle as { weighing?: unknown }).weighing;
  const embeddedJournal = Array.isArray((bundle as { journal?: unknown }).journal) ? ((bundle as { journal?: unknown[] }).journal as unknown[]) : [];
  const weighingSpecies = new Map<string, string>();
  for (const [id, node] of nodeMap) weighingSpecies.set(id, String(node.species));
  const weighingStakeSpecies = new Map<string, string | undefined>();
  for (const [id, node] of nodeMap) {
    if (node.species === "stake") weighingStakeSpecies.set(id, stakeSpeciesOf({ metadata: node.metadata as NodeMetadata | undefined }));
  }
  for (const finding of validateWeighingSection(weighing, weighingSpecies, embeddedJournal, weighingStakeSpecies)) {
    warn(finding.path, finding.rule, finding.message);
  }

  // --- Snapshot ↔ journal cross-checks (Format Level 2, docs/spec/journal.md) ---
  // Runs only when a non-empty `journal` is embedded; the checks compare the
  // journal to the snapshot by value. Deliberately kept in the zod-free journal
  // module so it bundles into the standalone validator.
  for (const finding of crossCheckJournal(bundle)) findings.push(finding);

  return result();
}
