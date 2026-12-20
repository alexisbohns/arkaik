/**
 * The v1 tool catalog (docs/spec/mcp.md § Tool Catalog) — read tools are
 * projections, write tools follow the validator-gated dual-write path
 * (store.ts). Every result is JSON text; every schema enum comes from
 * `@arkaik/schema` ids so the catalog can't drift from the format.
 */

import {
  EDGE_TYPE_IDS,
  FORMAT_IDS,
  formatRefusal,
  MAX_SCREENSHOT_UPLOAD_BYTES,
  PLATFORM_IDS,
  SPECIES_IDS,
  STATUS_IDS,
  VALUE_IDS,
  MutationError,
  acceptancesCovering,
  answerTypesOf,
  applyOps,
  buildProductGraph,
  computeBacklog,
  computeChangelog,
  computeMapSubgraph,
  computeNodeTimeline,
  deriveNodeId,
  edgeId,
  hasParityGap,
  listMaps,
  normalizeStatus,
  orderEvents,
  resolvePlatformStatus,
  SIGNAL_SOURCE_KINDS,
  STAKE_PROVENANCE_IDS,
  stakeCatalogOf,
  stakeEvidenceEventIds,
  stakeMetadataWith,
  type Edge,
  type EventInput,
  type FormatId,
  type JournalEvent,
  type MutationOp,
  type MutationOutcome,
  type Node,
  type PlatformId,
  type Project,
  type ReleaseTaggedEvent,
  type ValueId,
  sniffScreenshotImage,
} from "@arkaik/schema";
import { readFile, stat } from "node:fs/promises";

import { ToolError, type ToolDefinition, type ToolHandler } from "./protocol";
import { buildKritikCatalog } from "./kritik-tools";
import { buildDecideCatalog } from "./decide-tools";
import { buildQualifyCatalog } from "./qualify-tools";
import { buildWeighingCatalog } from "./weighing-tools";
import type { LoadedGraph as StoreLoadedGraph, Store, WriteResult } from "./store";

interface ToolContext {
  store: Store;
  /**
   * The repo root holding `docs/quality/`, when this session runs against a
   * checkout. The `kritik_*` tools need it and nothing else does; hosted mode
   * leaves it unset and they refuse with an explanation.
   */
  qualityRoot?: string;
}

/** The tools' view of a loaded graph — narrowed from the Store's shape. */
export interface LoadedGraph {
  loaded: StoreLoadedGraph["loaded"];
  nodes: Node[];
  edges: Edge[];
  project: Project;
  journal: JournalEvent[];
}

/**
 * A fresh read per tool call, from whichever Store this session was given.
 * Errors become ToolErrors so a bad path or an unreachable server surfaces to
 * the agent as an actionable message rather than a protocol fault.
 */
async function load(ctx: ToolContext): Promise<LoadedGraph> {
  let graph: StoreLoadedGraph;
  try {
    graph = await ctx.store.load();
  } catch (error) {
    throw new ToolError(`Cannot load ${ctx.store.describe()}: ${(error as Error).message}`);
  }
  return {
    loaded: graph.loaded,
    nodes: graph.nodes as Node[],
    edges: graph.edges as Edge[],
    project: graph.project,
    journal: graph.journal,
  };
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new ToolError(`\`${key}\` is required and must be a non-empty string.`);
  }
  return value;
}

/**
 * A caller-supplied status, normalized. The advertised enums carry only the
 * current seven ids, but an agent replaying older instructions may still say
 * `prioritized` or `blocked` — those map to their v3 meaning rather than
 * refusing, and anything else is refused naming the ids that are accepted.
 */
function normalizeStatusArg(value: string): Node["status"] {
  const normalized = normalizeStatus(value);
  if (normalized === undefined) {
    throw new ToolError(`"${value}" is not a status (expected one of: ${STATUS_IDS.join(", ")}).`);
  }
  return normalized;
}

function findNode(nodes: Node[], nodeId: string): Node {
  const node = nodes.find((candidate) => candidate.id === nodeId);
  if (!node) throw new ToolError(`No node with id "${nodeId}".`);
  return node;
}

function nodeSummary(node: Node, graph?: { nodes: Node[]; edges: Edge[] }) {
  const base = { id: node.id, title: node.title, species: node.species, status: node.status, platforms: node.platforms };
  // A stake's kind is what tells one stake from another in a list.
  if (node.species === "stake") {
    const md = node.metadata;
    return {
      ...base,
      stake_species: md?.stake_species ?? null,
      provenance: md?.provenance ?? "observed",
      // The user-facing kinds only carry these (a requirement, risk or defect is read against a Kritik criterion).
      ...(md?.felt !== undefined ? { felt: md.felt } : {}),
      ...(md?.matters !== undefined ? { matters: md.matters } : {}),
      ...(md?.frequency !== undefined ? { frequency: md.frequency } : {}),
    };
  }
  // An option's answer types are what tell one option from another in a list. They are read from the stakes it
  // addresses, so a summary built without the graph leaves them out.
  if (node.species === "option") {
    return graph ? { ...base, answer_types: answerTypesOf(node.id, graph.nodes, graph.edges) } : base;
  }
  if (node.species !== "acceptance") return base;
  // Acceptances are the parity unit — without resolved per-platform statuses
  // and values in the summary, reading parity costs one get_node per node.
  const platform_statuses = Object.fromEntries(
    node.platforms.map((platform) => [platform, resolvePlatformStatus(node, platform)]),
  );
  return { ...base, platform_statuses, values: node.metadata?.values ?? [] };
}

/** Unwrap a write result: refusals become isError tool results with the pathed findings. */
function unwrap(result: WriteResult): { warnings: unknown[]; events: JournalEvent[] } {
  if (!result.ok) {
    throw new ToolError("Mutation refused by validateBundle — nothing was written.", {
      findings: result.errors,
      warnings: result.warnings,
    });
  }
  return { warnings: result.warnings, events: result.events };
}

const UPDATABLE_NODE_FIELDS = new Set(["title", "description", "status", "platforms", "metadata"]);

/** Narrow a tool argument to a platform id, refusing anything else. */
function requirePlatform(args: Record<string, unknown>): PlatformId {
  const raw = requireString(args, "platform");
  const platform = PLATFORM_IDS.find((id) => id === raw);
  if (platform === undefined) {
    throw new ToolError(`"${raw}" is not a platform (expected one of: ${PLATFORM_IDS.join(", ")}).`);
  }
  return platform;
}

/** The optional `format` argument (a screen format of `web`), refusing anything that is not one. Whether the platform has formats is the op's call. */
function optionalFormat(args: Record<string, unknown>): { format?: FormatId } {
  if (args.format === undefined) return {};
  const format = FORMAT_IDS.find((id) => id === args.format);
  if (format === undefined) {
    throw new ToolError(`${JSON.stringify(args.format)} is not a screen format (expected one of: ${FORMAT_IDS.join(", ")}).`);
  }
  return { format };
}

/**
 * Refuse to report a format slot as written when the store's events do not say
 * so. A deployment from before web formats drops `format` from the op and
 * writes the plain web slot, while the node computed here shows the format
 * filled; the events a hosted project returns are the server's own. The file
 * store writes the events it returns, so it always passes.
 */
function requireFormatHonoured(events: readonly JournalEvent[], nodeId: string, format: FormatId | undefined): void {
  if (format === undefined) return;
  const written = events.filter(
    (event) => (event.type === "screenshot.recorded" || event.type === "screenshot.removed") && event.node_id === nodeId && event.platform === "web",
  );
  if (written.some((event) => event.format === format)) return;
  if (written.length > 0) {
    throw new ToolError(
      `This deployment predates web formats: it ignored format "${format}", and the plain web screenshot of ${nodeId} was changed instead. Update the app, then check that screenshot.`,
      { events: written },
    );
  }
  throw new ToolError(
    `The server wrote nothing for format "${format}" of ${nodeId}: either someone else just made the same change, or this deployment predates web formats and needs an update. Read the node again before relying on that screenshot.`,
  );
}

/**
 * Upload a local image into the hosted project's private bucket and return its
 * authenticated URL (spec 2026-12-19). Refused in repo mode, where a
 * screenshot is a relative path next to the bundle and nothing is uploaded.
 */
async function uploadScreenshotFile(ctx: ToolContext, file: string): Promise<{ id: string; url: string }> {
  if (ctx.store.uploadAsset === undefined) {
    throw new ToolError(
      "Uploading a screenshot works on hosted projects only. In a repo, commit the image next to the bundle and record it with form: path.",
    );
  }
  // Checked here, before anything is sent: a mistyped or hostile path must not
  // ship a private file to the remote just so the server can refuse it.
  let bytes: Uint8Array;
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new ToolError(`${file} is not a file.`);
    if (info.size > MAX_SCREENSHOT_UPLOAD_BYTES) {
      throw new ToolError(`${file} is ${info.size} bytes; a screenshot may be at most ${MAX_SCREENSHOT_UPLOAD_BYTES} (4 MB).`);
    }
    bytes = new Uint8Array(await readFile(file));
  } catch (error) {
    if (error instanceof ToolError) throw error;
    throw new ToolError(`Cannot read ${file}: ${(error as Error).message}`);
  }
  if (sniffScreenshotImage(bytes) === null) {
    throw new ToolError(`${file} is not a PNG, JPEG, WebP or GIF image; nothing was uploaded.`);
  }
  try {
    const uploaded = await ctx.store.uploadAsset(bytes);
    return { id: uploaded.id, url: uploaded.url };
  } catch (error) {
    throw new ToolError(`Upload refused: ${(error as Error).message}`);
  }
}

/** Narrow a tool argument to a screenshot form, refusing anything else. */
function requireScreenshotForm(args: Record<string, unknown>): "url" | "path" | "data" {
  const raw = requireString(args, "form");
  if (raw === "url" || raw === "path" || raw === "data") return raw;
  throw new ToolError(`"${raw}" is not a screenshot form (url, path or data).`);
}

/**
 * Run ops through the shared mutation core, mapping a refusal onto a ToolError.
 *
 * The semantics — composes-edge synthesis, the flow-cycle guard, edge-id
 * normalization, the delete cascade — moved to `@arkaik/schema`'s `applyOps`
 * (packages/schema/src/mutate.ts) so this server, the browser app, and the
 * hosted store cannot drift. This server gained the cycle guard in that move:
 * it previously let a cycle through to `validateBundle`, which caught it as a
 * `flow-cycle` finding rather than an up-front refusal.
 */
function mutate(graph: LoadedGraph, ops: MutationOp[]): MutationOutcome {
  try {
    return applyOps({ projectId: graph.project.id, nodes: graph.nodes, edges: graph.edges }, ops);
  } catch (err) {
    if (err instanceof MutationError) throw new ToolError(`${err.code}: ${err.message}`);
    throw err;
  }
}

/** Release list for `get_changelog` with no version: newest first by each version's latest marker. */
function listReleases(journal: JournalEvent[], nodesById: Map<string, Node>) {
  const latestByVersion = new Map<string, ReleaseTaggedEvent>();
  for (const event of orderEvents(journal)) {
    if (event.type !== "release.tagged") continue;
    const tag = event as ReleaseTaggedEvent;
    latestByVersion.set(tag.version, tag);
  }
  return [...latestByVersion.values()]
    .sort((a, b) => (a.ts === b.ts ? (a.id < b.id ? 1 : -1) : a.ts < b.ts ? 1 : -1))
    .map((tag) => ({
      version: tag.version,
      ts: tag.ts,
      ...(tag.platform !== undefined ? { platform: tag.platform } : {}),
      ...(tag.notes !== undefined ? { notes: tag.notes } : {}),
      eventCount: computeChangelog(journal, tag.version, { nodesById }).events.length,
    }));
}

export function buildCatalog(ctx: ToolContext): { tools: ToolDefinition[]; handlers: Record<string, ToolHandler> } {
  const tools: ToolDefinition[] = [];
  const handlers: Record<string, ToolHandler> = {};

  const tool = (definition: ToolDefinition, handler: ToolHandler) => {
    tools.push(definition);
    handlers[definition.name] = handler;
  };

  // ---- Read tools -----------------------------------------------------------

  tool(
    {
      name: "list_nodes",
      description:
        "List nodes in the product graph, filtered by species, status, platform, value element, covers-anchor, parity gap, and/or a case-insensitive title/description substring. Returns summaries (acceptances include platform_statuses + values).",
      inputSchema: {
        type: "object",
        properties: {
          species: { type: "string", enum: [...SPECIES_IDS] },
          status: { type: "string", enum: [...STATUS_IDS] },
          platform: { type: "string", enum: [...PLATFORM_IDS] },
          value: {
            type: "string",
            enum: [...VALUE_IDS],
            description: "Only acceptances tagged with this value element.",
          },
          anchor: {
            type: "string",
            description: "Node id — only acceptances covering it via a covers edge.",
          },
          parity_gap: {
            type: "boolean",
            description: "Only acceptances delivered (live) on ≥1 applicable platform but not all.",
          },
          query: { type: "string", description: "Case-insensitive substring over title + description." },
          limit: { type: "integer", minimum: 1, description: "Default 50." },
        },
        additionalProperties: false,
      },
    },
    async (args) => {
      const { nodes, edges } = await load(ctx);
      const query = typeof args.query === "string" ? args.query.toLowerCase() : undefined;
      const limit = typeof args.limit === "number" && args.limit >= 1 ? Math.floor(args.limit) : 50;
      const status = typeof args.status === "string" ? normalizeStatusArg(args.status) : undefined;
      const anchorCoveringIds =
        typeof args.anchor === "string"
          ? new Set(acceptancesCovering(args.anchor, nodes, edges).map((node) => node.id))
          : undefined;

      const matches = nodes.filter((node) => {
        if (typeof args.species === "string" && node.species !== args.species) return false;
        if (status !== undefined && node.status !== status) return false;
        if (typeof args.platform === "string" && !node.platforms.includes(args.platform as Node["platforms"][number]))
          return false;
        if (typeof args.value === "string" && (node.species !== "acceptance" || !(node.metadata?.values ?? []).includes(args.value as ValueId))) return false;
        if (anchorCoveringIds !== undefined && !anchorCoveringIds.has(node.id)) return false;
        if (args.parity_gap === true && (node.species !== "acceptance" || !hasParityGap(node))) return false;
        if (query !== undefined) {
          const haystack = `${node.title}\n${node.description ?? ""}`.toLowerCase();
          if (!haystack.includes(query)) return false;
        }
        return true;
      });

      return { total: matches.length, nodes: matches.slice(0, limit).map((node) => nodeSummary(node, { nodes, edges })) };
    },
  );

  tool(
    {
      name: "get_node",
      description:
        "Fetch one node in full: fields, its edges with neighbor titles, the flows that use it, its journal timeline, and (views/flows) the acceptances covering it.",
      inputSchema: {
        type: "object",
        properties: { node_id: { type: "string" } },
        required: ["node_id"],
        additionalProperties: false,
      },
    },
    async (args) => {
      const nodeId = requireString(args, "node_id");
      const { nodes, edges, journal } = await load(ctx);
      const node = findNode(nodes, nodeId);
      const nodesById = new Map(nodes.map((candidate) => [candidate.id, candidate]));

      const relatedEdges = edges
        .filter((edge) => edge.source_id === nodeId || edge.target_id === nodeId)
        .map((edge) => {
          const otherId = edge.source_id === nodeId ? edge.target_id : edge.source_id;
          const other = nodesById.get(otherId);
          return {
            id: edge.id,
            edge_type: edge.edge_type,
            direction: edge.source_id === nodeId ? "out" : "in",
            other: other ? { id: other.id, title: other.title, species: other.species } : { id: otherId },
          };
        });

      // "Where used": flows composing this node, plus flows whose playlist references it.
      const composingFlowIds = new Set(
        edges
          .filter((edge) => edge.edge_type === "composes" && edge.target_id === nodeId)
          .map((edge) => edge.source_id),
      );
      for (const candidate of nodes) {
        if (candidate.species !== "flow") continue;
        const playlist = candidate.metadata?.playlist;
        if (playlist !== undefined && JSON.stringify(playlist).includes(`"${nodeId}"`)) {
          composingFlowIds.add(candidate.id);
        }
      }
      const whereUsedFlows = [...composingFlowIds]
        .map((flowId) => nodesById.get(flowId))
        .filter((flow): flow is Node => flow !== undefined && flow.species === "flow")
        .map((flow) => ({ id: flow.id, title: flow.title }));

      const covered_by =
        node.species === "view" || node.species === "flow"
          ? acceptancesCovering(nodeId, nodes, edges).map((node) => nodeSummary(node))
          : undefined;

      return {
        node,
        edges: relatedEdges,
        whereUsedFlows,
        timeline: computeNodeTimeline(journal, nodeId, { evidenceEventIds: stakeEvidenceEventIds([node]) }),
        ...(covered_by !== undefined ? { covered_by } : {}),
      };
    },
  );

  tool(
    {
      name: "get_changelog",
      description:
        "Without a version: every tagged release, newest first, with change counts. With a version: that release's changelog slice.",
      inputSchema: {
        type: "object",
        properties: { version: { type: "string" } },
        additionalProperties: false,
      },
    },
    async (args) => {
      const { nodes, journal } = await load(ctx);
      const nodesById = new Map(nodes.map((node) => [node.id, node]));
      if (typeof args.version === "string") {
        return computeChangelog(journal, args.version, { nodesById });
      }
      return { releases: listReleases(journal, nodesById) };
    },
  );

  tool(
    {
      name: "get_backlog",
      description: "Open ideas and requests — journal items not yet realized as nodes in the snapshot.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    async () => {
      const { nodes, journal } = await load(ctx);
      return computeBacklog(journal, {
        existingNodeIds: new Set(nodes.map((node) => node.id)),
        evidencedEventIds: stakeEvidenceEventIds(nodes),
      });
    },
  );

  tool(
    {
      name: "list_maps",
      description:
        "Every map the project offers — built-ins plus stored definitions — with live subgraph sizes. A definition carrying a `product` is counted through that restriction, as the canvas draws it.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    async () => {
      const { nodes, edges, project } = await load(ctx);
      // One traversal for the whole catalog: `computeMapSubgraph` would build a
      // ProductGraph per scoped map otherwise. The restriction itself is the
      // function's (docs/spec/maps.md § Product Scope) — this layer resolves no
      // membership of its own, which is the whole point of issue #319's fix.
      const graph = buildProductGraph(nodes, edges);
      return {
        maps: listMaps(project).map((definition) => {
          const subgraph = computeMapSubgraph(definition, nodes, edges, { graph });
          return { definition, nodeCount: subgraph.nodes.length, edgeCount: subgraph.edges.length };
        }),
      };
    },
  );

  tool(
    {
      name: "get_map",
      description:
        "Resolve a map definition (built-in or stored) and return its computed subgraph. A definition carrying a `product` returns only that product's nodes — the same subgraph the canvas draws.",
      inputSchema: {
        type: "object",
        properties: { map_id: { type: "string" } },
        required: ["map_id"],
        additionalProperties: false,
      },
    },
    async (args) => {
      const mapId = requireString(args, "map_id");
      const { nodes, edges, project } = await load(ctx);
      const definition = listMaps(project).find((candidate) => candidate.id === mapId);
      if (!definition) throw new ToolError(`No map with id "${mapId}".`);
      const subgraph = computeMapSubgraph(definition, nodes, edges);
      return { definition, nodes: subgraph.nodes, edges: subgraph.edges };
    },
  );

  tool(
    {
      name: "validate_bundle",
      description: "Run the full validator over the bundle (+ journal sidecar): errors, warnings, and line findings.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    async () => {
      const { loaded } = await load(ctx);
      return {
        valid: loaded.valid,
        errors: loaded.result.errors,
        warnings: loaded.result.warnings,
        sidecarFindings: loaded.sidecarFindings,
      };
    },
  );

  // ---- Write tools (dual-write, validator-gated) ----------------------------

  tool(
    {
      name: "create_node",
      description:
        "Create a node. The id derives from species + title; the mutation is refused (nothing written) if the result fails validation. For a flow, pass its populated metadata.playlist here — the matching composes edges to every referenced view/sub-flow are synthesized in the same mutation, so a full flow lands in one call. A decision, a stake or an option takes platforms: []; a stake also takes metadata.stake_species (bug, friction, need, requirement, risk or defect) and is anchored with a concerns edge to the flow, view, data model or endpoint it is about; an option never exists without a stake, so link it to the stake it addresses with an addresses edge.",
      inputSchema: {
        type: "object",
        properties: {
          species: { type: "string", enum: [...SPECIES_IDS] },
          title: { type: "string" },
          description: { type: "string" },
          status: { type: "string", enum: [...STATUS_IDS], description: "Default: idea." },
          platforms: { type: "array", items: { type: "string", enum: [...PLATFORM_IDS] } },
          metadata: { type: "object" },
        },
        required: ["species", "title", "platforms"],
        additionalProperties: false,
      },
    },
    async (args) => {
      const graph = await load(ctx);
      const species = requireString(args, "species") as Node["species"];
      const title = requireString(args, "title");
      const platforms = Array.isArray(args.platforms) ? (args.platforms as Node["platforms"]) : [];

      const node: Node = {
        id: deriveNodeId(species, title, graph.nodes.map((candidate) => candidate.id)),
        project_id: graph.project.id,
        title,
        species,
        status: typeof args.status === "string" ? normalizeStatusArg(args.status) : "idea",
        platforms,
        ...(typeof args.description === "string" ? { description: args.description } : {}),
        ...(typeof args.metadata === "object" && args.metadata !== null
          ? { metadata: args.metadata as Node["metadata"] }
          : {}),
      };

      // applyOps folds in the composes edges a populated playlist requires, so
      // a full flow still lands in one validated write (issue #263).
      const ops: MutationOp[] = [{ op: "create_node", node }];
      const outcome = mutate(graph, ops);
      const result = await ctx.store.persist(
        graph,
        { nodes: outcome.nodes, edges: outcome.edges, ops },
        outcome.eventInputs,
      );
      const { warnings, events } = unwrap(result);
      return { node, edges: outcome.synthesizedEdges, events, warnings };
    },
  );

  tool(
    {
      name: "update_node",
      description:
        "Patch a node's title, description, status, platforms, or metadata. Journal events derive from the diff; refused if validation fails. When a flow's metadata.playlist gains a view/sub-flow, the matching composes edge is synthesized in the same mutation. A patched `metadata` REPLACES the node's metadata whole — send every key you keep — except on a stake, where it is MERGED key by key (a key set to null is cleared) and the stake rules apply: a bug is felt as expected, and a requirement, risk or defect carries no felt, matters or frequency. So `{metadata:{felt:\"wanted\"}}` on a need sets only that field.",
      inputSchema: {
        type: "object",
        properties: {
          node_id: { type: "string" },
          patch: {
            type: "object",
            properties: {
              title: { type: "string" },
              description: { type: "string" },
              status: { type: "string", enum: [...STATUS_IDS] },
              platforms: { type: "array", items: { type: "string", enum: [...PLATFORM_IDS] } },
              metadata: { type: "object" },
            },
            additionalProperties: false,
          },
        },
        required: ["node_id", "patch"],
        additionalProperties: false,
      },
    },
    async (args) => {
      const nodeId = requireString(args, "node_id");
      if (typeof args.patch !== "object" || args.patch === null || Array.isArray(args.patch)) {
        throw new ToolError("`patch` is required and must be an object.");
      }
      const patch = args.patch as Partial<Node>;
      for (const key of Object.keys(patch)) {
        if (!UPDATABLE_NODE_FIELDS.has(key)) {
          throw new ToolError(`Field "${key}" cannot be patched (allowed: ${[...UPDATABLE_NODE_FIELDS].join(", ")}).`);
        }
      }
      // A legacy id in the patch lands at its current-vocabulary meaning; an
      // unknown one is refused here, before the mutation runs.
      if (typeof patch.status === "string") patch.status = normalizeStatusArg(patch.status);

      const graph = await load(ctx);
      const current = findNode(graph.nodes, nodeId);

      // A stake's metadata is the durable link to its signal and its kind (evidence, stake_species, catalog), so a patch
      // that names one field must not erase the rest: merge it, null clearing a key, and let the stake rules apply.
      if (current.species === "stake" && patch.metadata !== undefined) {
        if (typeof patch.metadata !== "object" || patch.metadata === null || Array.isArray(patch.metadata)) {
          throw new ToolError("`patch.metadata` must be an object.");
        }
        const merged: Record<string, unknown> = { ...(current.metadata ?? {}) };
        for (const [key, value] of Object.entries(patch.metadata as Record<string, unknown>)) {
          if (value === null) delete merged[key];
          else merged[key] = value;
        }
        // The verified criterion version belongs to the criterion it was verified against: a patch that moves the
        // catalog link without restating the version drops it, as the editor's own catalog write does.
        const before = stakeCatalogOf(current);
        const after = stakeCatalogOf({ metadata: merged as Node["metadata"] });
        if ((before?.source !== after?.source || before?.id !== after?.id) && !("verified_criterion_version" in patch.metadata)) {
          delete merged.verified_criterion_version;
        }
        patch.metadata = stakeMetadataWith(merged as Node["metadata"], {});
      }

      // applyOps derives no events for a patch that changes nothing, which is
      // how a no-op stays a no-op: nothing is written and no journal line lands.
      const ops: MutationOp[] = [{ op: "update_node", node_id: nodeId, patch }];
      const outcome = mutate(graph, ops);
      if (outcome.eventInputs.length === 0) {
        return { node: current, events: [], note: "No-op patch — nothing changed, nothing written." };
      }

      const updated = outcome.nodes.find((candidate) => candidate.id === nodeId)!;
      const result = await ctx.store.persist(
        graph,
        { nodes: outcome.nodes, edges: outcome.edges, ops },
        outcome.eventInputs,
      );
      const { warnings, events } = unwrap(result);
      return { node: updated, edges: outcome.synthesizedEdges, events, warnings };
    },
  );

  tool(
    {
      name: "upload_screenshot",
      description:
        "Hosted projects only: upload a local image (PNG, JPEG, WebP or GIF, up to 4 MB) into the project's private storage and get back its url. The url works only for people who can read the project; record it with record_screenshot (form: url), or pass `file` to record_screenshot to do both at once. The same image uploaded twice is the same url.",
      inputSchema: {
        type: "object",
        properties: { file: { type: "string", description: "Path to the image on this machine." } },
        required: ["file"],
        additionalProperties: false,
      },
    },
    async (args) => uploadScreenshotFile(ctx, requireString(args, "file")),
  );

  tool(
    {
      name: "record_screenshot",
      description:
        "Record a screenshot for one slot of a view or acceptance (screenshot.recorded): a platform, or — for web, when the product captures both layouts — one `format` (mobile or desktop) of it. Give `form` and `value` — url (https), path (relative to the bundle) or data (an image data URI) — or, on a hosted project, `file` instead: a local image that is uploaded to the project's private storage first and recorded by its url. Source is manual; CI posts through the screenshots door. Never patch metadata.platformScreenshots or metadata.webFormatScreenshots with update_node.",
      inputSchema: {
        type: "object",
        properties: {
          node_id: { type: "string" },
          platform: { type: "string", enum: [...PLATFORM_IDS] },
          format: { type: "string", enum: [...FORMAT_IDS], description: "web only: the screen format this shot is for. Omit for the plain platform slot." },
          form: { type: "string", enum: ["url", "path", "data"] },
          value: { type: "string", description: "The https URL, relative path or image data URI, per form." },
          file: { type: "string", description: "Hosted only, instead of form and value: a local image to upload and record." },
          detail: { type: "string" },
        },
        required: ["node_id", "platform"],
        additionalProperties: false,
      },
    },
    async (args) => {
      const nodeId = requireString(args, "node_id");
      const platform = requirePlatform(args);
      const format = optionalFormat(args);
      // Before any upload: a format that cannot name a slot must not leave an unused private object behind.
      const misplaced = formatRefusal(platform, format.format);
      if (misplaced) throw new ToolError(`${misplaced.code}: ${misplaced.message}`);
      let form: "url" | "path" | "data";
      let value: string;
      if (args.file !== undefined) {
        if (args.form !== undefined || args.value !== undefined) {
          throw new ToolError("Give either `file`, or `form` and `value` — not both.");
        }
        form = "url";
        value = (await uploadScreenshotFile(ctx, requireString(args, "file"))).url;
      } else {
        form = requireScreenshotForm(args);
        value = requireString(args, "value");
      }
      const graph = await load(ctx);
      const ops: MutationOp[] = [
        {
          op: "record_screenshot",
          node_id: nodeId,
          platform,
          ...format,
          source: "manual",
          form,
          value,
          ...(typeof args.detail === "string" && args.detail !== "" ? { detail: args.detail } : {}),
        },
      ];
      const outcome = mutate(graph, ops);
      const node = outcome.nodes.find((candidate) => candidate.id === nodeId)!;
      if (outcome.eventInputs.length === 0) {
        return { node, events: [], note: "No-op — the slot already holds this value, or a newer CI shot outranks it; nothing written." };
      }
      const result = await ctx.store.persist(graph, { nodes: outcome.nodes, edges: outcome.edges, ops }, outcome.eventInputs);
      const { warnings, events } = unwrap(result);
      requireFormatHonoured(events, nodeId, format.format);
      return { node, events, warnings };
    },
  );

  tool(
    {
      name: "remove_screenshot",
      description: "Clear one slot's screenshot (screenshot.removed): a platform, or one `format` (mobile or desktop) of web. The slot's CI order watermark survives, so a late CI re-run cannot bring the shot back.",
      inputSchema: {
        type: "object",
        properties: {
          node_id: { type: "string" },
          platform: { type: "string", enum: [...PLATFORM_IDS] },
          format: { type: "string", enum: [...FORMAT_IDS], description: "web only: the screen format to clear. Omit for the plain platform slot." },
        },
        required: ["node_id", "platform"],
        additionalProperties: false,
      },
    },
    async (args) => {
      const nodeId = requireString(args, "node_id");
      const platform = requirePlatform(args);
      const format = optionalFormat(args);
      const graph = await load(ctx);
      const ops: MutationOp[] = [{ op: "remove_screenshot", node_id: nodeId, platform, ...format }];
      const outcome = mutate(graph, ops);
      const node = outcome.nodes.find((candidate) => candidate.id === nodeId)!;
      if (outcome.eventInputs.length === 0) return { node, events: [], note: "No-op — the slot was already empty." };
      const result = await ctx.store.persist(graph, { nodes: outcome.nodes, edges: outcome.edges, ops }, outcome.eventInputs);
      const { warnings, events } = unwrap(result);
      requireFormatHonoured(events, nodeId, format.format);
      return { node, events, warnings };
    },
  );

  tool(
    {
      name: "delete_node",
      description: "Delete a node and cascade its edges. Emits node.deleted (the edge cascade is implied).",
      inputSchema: {
        type: "object",
        properties: { node_id: { type: "string" } },
        required: ["node_id"],
        additionalProperties: false,
      },
    },
    async (args) => {
      const nodeId = requireString(args, "node_id");
      const graph = await load(ctx);
      const node = findNode(graph.nodes, nodeId);

      const ops: MutationOp[] = [{ op: "delete_node", node_id: nodeId }];
      const outcome = mutate(graph, ops);
      const result = await ctx.store.persist(
        graph,
        { nodes: outcome.nodes, edges: outcome.edges, ops },
        outcome.eventInputs,
      );
      const { warnings, events } = unwrap(result);
      return { removed: node, cascadedEdgeIds: outcome.cascadedEdgeIds, events, warnings };
    },
  );

  tool(
    {
      name: "add_edge",
      description:
        "Connect two nodes. The edge id derives from the endpoints; a dangling or duplicate edge is refused by the validator.",
      inputSchema: {
        type: "object",
        properties: {
          source_id: { type: "string" },
          target_id: { type: "string" },
          edge_type: { type: "string", enum: [...EDGE_TYPE_IDS] },
        },
        required: ["source_id", "target_id", "edge_type"],
        additionalProperties: false,
      },
    },
    async (args) => {
      const sourceId = requireString(args, "source_id");
      const targetId = requireString(args, "target_id");
      const edgeType = requireString(args, "edge_type") as Edge["edge_type"];
      const graph = await load(ctx);

      const edge: Edge = {
        id: edgeId(sourceId, targetId),
        project_id: graph.project.id,
        source_id: sourceId,
        target_id: targetId,
        edge_type: edgeType,
      };
      // applyOps treats re-adding an identical edge as a no-op (synthesis and an
      // explicit create can legitimately race for the same composes edge). This
      // tool is the explicit path, so it keeps saying so out loud.
      if (graph.edges.some((candidate) => candidate.id === edge.id)) {
        throw new ToolError(`Edge "${edge.id}" already exists.`);
      }

      const ops: MutationOp[] = [{ op: "create_edge", edge }];
      const outcome = mutate(graph, ops);
      const result = await ctx.store.persist(
        graph,
        { nodes: outcome.nodes, edges: outcome.edges, ops },
        outcome.eventInputs,
      );
      const { warnings, events } = unwrap(result);
      return { edge, events, warnings };
    },
  );

  tool(
    {
      name: "remove_edge",
      description: "Remove an edge by id.",
      inputSchema: {
        type: "object",
        properties: { edge_id: { type: "string" } },
        required: ["edge_id"],
        additionalProperties: false,
      },
    },
    async (args) => {
      const edgeIdArg = requireString(args, "edge_id");
      const graph = await load(ctx);
      const edge = graph.edges.find((candidate) => candidate.id === edgeIdArg);
      if (!edge) throw new ToolError(`No edge with id "${edgeIdArg}".`);

      const ops: MutationOp[] = [{ op: "delete_edge", edge_id: edgeIdArg }];
      const outcome = mutate(graph, ops);
      const result = await ctx.store.persist(
        graph,
        { nodes: outcome.nodes, edges: outcome.edges, ops },
        outcome.eventInputs,
      );
      const { warnings, events } = unwrap(result);
      return { removed: edge, events, warnings };
    },
  );

  const journalOnly = (type: "idea.proposed" | "request.filed") => async (args: Record<string, unknown>) => {
    const title = requireString(args, "title");
    const graph = await load(ctx);
    const payload: Record<string, unknown> = { title };
    if (typeof args.description === "string") payload.description = args.description;
    if (typeof args.node_id === "string") payload.node_id = args.node_id;
    if (type === "request.filed") {
      for (const key of ["source", "verbatim", "finding_id", "criterion_id", "url"] as const) {
        if (typeof args[key] === "string") payload[key] = args[key];
      }
      // Out-of-vocabulary values are refused here with a plain message, before
      // anything is written (the zod schema would refuse them too, less kindly).
      if (args.source_kind !== undefined) {
        if (!(SIGNAL_SOURCE_KINDS as readonly unknown[]).includes(args.source_kind)) {
          throw new ToolError(`source_kind must be one of: ${SIGNAL_SOURCE_KINDS.join(", ")}.`);
        }
        payload.source_kind = args.source_kind;
      }
      if (args.provenance !== undefined) {
        if (!(STAKE_PROVENANCE_IDS as readonly unknown[]).includes(args.provenance)) {
          throw new ToolError(`provenance must be one of: ${STAKE_PROVENANCE_IDS.join(", ")}.`);
        }
        payload.provenance = args.provenance;
      }
      if (args.stake_ids !== undefined) {
        if (!Array.isArray(args.stake_ids) || args.stake_ids.some((id) => typeof id !== "string" || id === "")) {
          throw new ToolError("stake_ids must be an array of stake node ids.");
        }
        payload.stake_ids = args.stake_ids;
      }
    }

    const input: EventInput = { type, payload };
    const result = await ctx.store.persist(graph, {}, [input]);
    const { warnings, events } = unwrap(result);
    return { events, warnings };
  };

  tool(
    {
      name: "propose_idea",
      description: "Record an idea in the journal backlog (idea.proposed). Link it to a node once one exists.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string" },
          description: { type: "string" },
          node_id: { type: "string" },
        },
        required: ["title"],
        additionalProperties: false,
      },
    },
    journalOnly("idea.proposed"),
  );

  tool(
    {
      name: "file_request",
      description:
        "Record a signal in the journal backlog (request.filed): feedback, a ticket, an interview line, a form answer, an audit finding, an idea or a benchmark. Only title is required. source is the source's free name; source_kind says what sort it is; verbatim is the input exactly as voiced, never edited; provenance is observed (default) or anticipated; stake_ids names stakes already known; an audit-finding carries finding_id and criterion_id (never an F-… id in node_id or stake_ids). A signal is closed once a stake cites it as evidence.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string" },
          description: { type: "string" },
          source: { type: "string", description: "The source's own name, free text (\"beta-feedback\"). Not an enum." },
          node_id: { type: "string" },
          source_kind: { type: "string", enum: [...SIGNAL_SOURCE_KINDS] },
          verbatim: { type: "string", description: "The input exactly as voiced." },
          provenance: { type: "string", enum: [...STAKE_PROVENANCE_IDS] },
          stake_ids: { type: "array", items: { type: "string" }, description: "Stakes known at filing time." },
          finding_id: { type: "string", description: "source_kind audit-finding: the Kritik finding id." },
          criterion_id: { type: "string", description: "source_kind audit-finding: the criterion id." },
          url: { type: "string" },
        },
        required: ["title"],
        additionalProperties: false,
      },
    },
    journalOnly("request.filed"),
  );

  // The quality layer's own tools (docs/rfcs/kritik.md § 4.4). Kept in their own
  // module because they are a self-contained namespace over a different store —
  // the docs/quality/ sidecars — reached through the same validated journal path.
  const kritik = buildKritikCatalog(ctx);
  tools.push(...kritik.tools);
  Object.assign(handlers, kritik.handlers);

  // The weighing layer's tools (docs/rfcs/weighing.md): the same shape as the
  // quality namespace above — a self-contained module over the docs/weighing/
  // sidecars in a repo and the hosted events route otherwise, reached through
  // the same validated gate every other writer uses.
  const weighing = buildWeighingCatalog(ctx);
  tools.push(...weighing.tools);
  Object.assign(handlers, weighing.handlers);

  // Qualification (docs/rfcs/stake-architecture.md § 9): route a signal to a
  // species and promote it to a stake. Ops only, so it works hosted too; it
  // shares this module's load / mutate / unwrap so it writes through the same gate.
  const qualify = buildQualifyCatalog(ctx, { load: () => load(ctx), mutate, unwrap });
  tools.push(...qualify.tools);
  Object.assign(handlers, qualify.handlers);

  // The decision (docs/rfcs/stake-architecture.md § 14, part B): record the
  // option chosen for a stake. Ops only, so it works hosted too, through the
  // same load / mutate / unwrap.
  const decide = buildDecideCatalog(ctx, { load: () => load(ctx), mutate, unwrap });
  tools.push(...decide.tools);
  Object.assign(handlers, decide.handlers);

  return { tools, handlers };
}
