import type { JournalPage, MutationOp, WeighingEventInput } from "@arkaik/schema";
import { toast } from "sonner";

import type {
  DataProvider,
  JournalProjection,
  ProjectAccessInfo,
  JournalStats,
  MutationResult,
  ReadJournalPageOptions,
  ProjectSummary,
  ReadJournalOptions,
  ReadProjectOptions,
  ReadResult,
  ReplaceProjectOptions,
} from "./data-provider";
import type { Edge, JournalEvent, Node, Project, ProjectBundle } from "./types";
import type { ProjectAnatomy } from "./project-anatomy";

/**
 * `DataProvider` over the hosted graph API (app/api/graph/**).
 *
 * Every hook and UI component already reads through `getProvider()`, and the
 * interface now carries `projectId` on every mutator, so this is a drop-in
 * backend: nothing above the data layer changes to make a project server-backed.
 *
 * WRITES ALL GO THROUGH ONE ENDPOINT. `POST .../mutations` takes a batch of ops,
 * so the single-op methods below are just batches of one. That means a create,
 * an update and a delete share one code path, one validator gate, and one
 * atomicity guarantee — there is no second way to write, and therefore no way
 * for the two to drift.
 *
 * WRITES ARE ONLINE-ONLY, deliberately. This provider holds no replay queue:
 * a queued mutation against a validator-gated server can become invalid
 * before it is sent, which reintroduces exactly the conflict handling this
 * architecture was chosen to avoid. What sits above it is a different thing —
 * a READ cache (`lib/data/project-queries.ts`, TanStack Query) that remembers
 * what this provider already answered and revalidates it against the server.
 * It never stores a write for later: every mutation still goes to the server
 * right away and fails loudly when the network is down. Local-first remains
 * its own mode, fully intact.
 *
 * READS CAN BE CONDITIONAL. `readProject`/`readJournal` send the validator the
 * cache stored as `If-None-Match` and turn the server's 304 into
 * `not-modified` — no body, no value: the cache keeps what it has. Nothing is
 * memoized here for the same reason there is no replay queue: this provider
 * is a transport, and the one copy of a read lives in the cache above it.
 * `cache: "no-store"` stays on every call — the browser's own HTTP cache
 * would only double-store what the query cache already validates.
 */

/** Server-owned project ids carry this prefix (lib/services/graph/store.ts). */
export const HOSTED_ID_PREFIX = "prj_";

/**
 * Whether an id names a hosted project.
 *
 * The prefix is the routing rule, not a heuristic: hosted ids are minted server
 * side as `prj_<random>` and the import path refuses to give a local project an
 * id in that namespace (see `lib/utils/export.ts`). So this is a total function
 * needing no lookup, no cache, and nothing that can go stale.
 */
export function isHostedProjectId(projectId: string): boolean {
  return projectId.startsWith(HOSTED_ID_PREFIX);
}

export interface RemoteProviderOptions {
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Defaults to same-origin. */
  baseUrl?: string;
}

/** What a reader is told when the server refuses their write. */
export const READ_ONLY_REFUSAL = "This project is shared with you read-only.";

/** An error carrying the server's structured body, so callers can render findings. */
export class RemoteProviderError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.name = "RemoteProviderError";
    this.status = status;
    this.body = body;
  }
}

function messageFor(status: number, body: unknown): string {
  const b = body as { error?: string; message?: string; errors?: Array<{ message?: string }> } | null;
  if (b?.errors?.length) {
    // Surface the first pathed finding — the whole list is on `.body`.
    return b.errors.map((f) => f.message).filter(Boolean).join("; ") || "Validation failed.";
  }
  return b?.message ?? b?.error ?? `Request failed (${status}).`;
}

export function createRemoteProvider(options: RemoteProviderOptions = {}): DataProvider {
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const base = options.baseUrl ?? "";

  /** The one answer a conditional read can get that has no body. */
  const NOT_MODIFIED = Symbol("not-modified");

  interface SendOptions {
    signal?: AbortSignal;
    /** Sent as `If-None-Match` when present — only a conditional read sets it. */
    ifNoneMatch?: string | null;
  }

  /**
   * The single choke point every call goes through. A 304 is recognized
   * BEFORE the `ok` check: it is not ok (2xx) and has no body, so the generic
   * error path would try to parse nothing and throw — and only a request that
   * sent `If-None-Match` can ever receive one.
   */
  async function send(path: string, init: RequestInit | undefined, options: SendOptions): Promise<Response | typeof NOT_MODIFIED> {
    const res = await doFetch(`${base}/api/graph${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(options.ifNoneMatch ? { "if-none-match": options.ifNoneMatch } : {}),
        ...(init?.headers ?? {}),
      },
      cache: "no-store",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (res.status === 304) return NOT_MODIFIED;
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      // A reader's write: the edit controls are already gone (Task 9's gates),
      // so this is the backstop for one that slipped through or a stale tab
      // after the share was downgraded. Say so once, in plain words, then
      // throw as ever — the caller's own error handling still runs.
      if (res.status === 403 && (body as { error?: string } | null)?.error === "read_only") {
        toast(READ_ONLY_REFUSAL);
      }
      throw new RemoteProviderError(res.status, body, messageFor(res.status, body));
    }
    return res;
  }

  async function request<T>(path: string, init?: RequestInit, options: SendOptions = {}): Promise<T> {
    const res = await send(path, init, { signal: options.signal });
    // Unreachable for an unconditional request — the server answers 304 only
    // to `If-None-Match` — but the type has to say so somewhere.
    if (res === NOT_MODIFIED) throw new RemoteProviderError(304, null, "Unexpected 304 on an unconditional read.");
    // A 204 is a success with nothing to parse — the archive route answers
    // one, and `res.json()` on its empty body throws AFTER the server already
    // did the work. Only callers that expect no body (`T` = void) get here.
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  /**
   * The journal route with its projection, if any. Comma-joined and encoded
   * once — the server splits on commas and accepts the repeated-parameter
   * form too, but one parameter keeps the URL (and the cache key it becomes
   * in a proxy log) short. An empty list is not a projection: it means the
   * caller has nothing to ask for, and the whole journal is the honest answer,
   * matching `normalizeJournalTypes` in the query cache.
   */
  function journalPath(projectId: string, types: readonly string[] | null | undefined): string {
    const base = `/projects/${encodeURIComponent(projectId)}/journal`;
    if (!types || types.length === 0) return base;
    return `${base}?types=${encodeURIComponent(types.join(","))}`;
  }

  /**
   * A GET that revalidates: `etag` (when given) travels as `If-None-Match`,
   * and the answer is either the fresh body with the validator the server
   * put on it, or the bodiless `not-modified`. A 404 still throws here; each
   * caller maps it to `missing` so a 401 or a 500 keeps surfacing as an error
   * rather than being mistaken for "no such project".
   */
  async function conditionalGet<T>(
    path: string,
    { etag, signal }: ReadProjectOptions,
  ): Promise<{ status: "not-modified" } | { status: "fresh"; body: T; etag: string | null }> {
    const res = await send(path, undefined, { signal, ifNoneMatch: etag });
    if (res === NOT_MODIFIED) return { status: "not-modified" };
    return { status: "fresh", body: (await res.json()) as T, etag: res.headers.get("etag") };
  }

  /**
   * The one write path — every mutator below is a batch of ops through here.
   *
   * The route answers with the strong version after the write and the journal
   * events it appended (app/api/graph/projects/[projectId]/mutations/route.ts);
   * `applyMutations` forwards both so the query cache can write the result
   * back without re-reading the project.
   */
  async function mutate(projectId: string, ops: MutationOp[]) {
    return request<{ version: string; nodes: Node[]; edges: Edge[]; events?: JournalEvent[] }>(
      `/projects/${encodeURIComponent(projectId)}/mutations`,
      { method: "POST", body: JSON.stringify({ ops }) },
    );
  }

  return {
    async getProject(id: string): Promise<ProjectBundle | undefined> {
      try {
        const { bundle } = await request<{ bundle: ProjectBundle }>(
          `/projects/${encodeURIComponent(id)}`,
        );
        return bundle;
      } catch (err) {
        // A missing project is `undefined`, matching the local provider — only
        // 404 though; a 401 or 500 must still surface as an error rather than
        // being mistaken for "no such project".
        if (err instanceof RemoteProviderError && err.status === 404) return undefined;
        throw err;
      }
    },

    async listProjects(): Promise<ProjectSummary[]> {
      const { projects } = await request<{
        projects: Array<{
          id: string;
          title: string;
          nodeCount: number;
          edgeCount: number;
          createdAt: string;
          updatedAt: string;
          anatomy?: ProjectAnatomy;
          access?: ProjectAccessInfo["access"];
          sharedBy?: string;
        }>;
      }>("/projects");
      return projects.map((p) => ({
        project: {
          id: p.id,
          title: p.title,
          created_at: p.createdAt,
          updated_at: p.updatedAt,
        } as Project,
        nodeCount: p.nodeCount,
        edgeCount: p.edgeCount,
        hosted: true,
        ...(p.anatomy ? { anatomy: p.anatomy } : {}),
        ...(p.access ? { access: p.access } : {}),
        ...(p.sharedBy ? { sharedBy: p.sharedBy } : {}),
      }));
    },

    async getProjectAccess(id: string): Promise<ProjectAccessInfo | undefined> {
      try {
        const { access, sharedBy } = await request<ProjectAccessInfo>(
          `/projects/${encodeURIComponent(id)}/access`,
        );
        return { access, ...(sharedBy ? { sharedBy } : {}) };
      } catch (err) {
        // Only a 404 means "no access": a stranger and a revoked reader both
        // get one. A 401 or a 500 must surface, not read as a revocation.
        if (err instanceof RemoteProviderError && err.status === 404) return undefined;
        throw err;
      }
    },

    async saveProject(bundle: ProjectBundle): Promise<void> {
      // Project-level fields only; the graph is edited through mutations.
      await request(`/projects/${encodeURIComponent(bundle.project.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ project: bundle.project }),
      });
    },

    async archiveProject(id: string): Promise<void> {
      await request(`/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
    },

    async getNodes(projectId: string): Promise<Node[]> {
      const { nodes } = await request<{ nodes: Node[] }>(
        `/projects/${encodeURIComponent(projectId)}/nodes`,
      );
      return nodes;
    },

    async getEdges(projectId: string): Promise<Edge[]> {
      const { edges } = await request<{ edges: Edge[] }>(
        `/projects/${encodeURIComponent(projectId)}/edges`,
      );
      return edges;
    },

    async getJournal(projectId: string, options?: JournalProjection): Promise<JournalEvent[]> {
      const { journal } = await request<{ journal: JournalEvent[] }>(journalPath(projectId, options?.types));
      return journal;
    },

    async createNode(node: Node): Promise<Node> {
      const result = await mutate(node.project_id, [{ op: "create_node", node }]);
      return result.nodes.find((candidate) => candidate.id === node.id) ?? node;
    },

    async updateNode(projectId, id, patch): Promise<Node> {
      const result = await mutate(projectId, [{ op: "update_node", node_id: id, patch }]);
      const updated = result.nodes.find((candidate) => candidate.id === id);
      if (!updated) throw new Error(`Node ${id} not found`);
      return updated;
    },

    async deleteNode(projectId: string, id: string): Promise<void> {
      await mutate(projectId, [{ op: "delete_node", node_id: id }]);
    },

    async deleteNodes(projectId: string, ids: string[]): Promise<void> {
      if (ids.length === 0) return;
      await mutate(projectId, [{ op: "delete_nodes", node_ids: ids }]);
    },

    async createEdge(edge: Edge): Promise<Edge> {
      const result = await mutate(edge.project_id, [{ op: "create_edge", edge }]);
      // The server normalizes the id to `e-{source}-{target}`, so the stored
      // edge is the one to return — not the caller's input.
      const created = result.edges.find(
        (candidate) => candidate.source_id === edge.source_id && candidate.target_id === edge.target_id,
      );
      return created ?? edge;
    },

    async deleteEdge(projectId: string, id: string): Promise<void> {
      await mutate(projectId, [{ op: "delete_edge", edge_id: id }]);
    },

    async applyMutations(projectId: string, ops: MutationOp[]): Promise<MutationResult> {
      const result = await mutate(projectId, ops);
      return { nodes: result.nodes, edges: result.edges, version: result.version, events: result.events };
    },

    async exportProject(id: string): Promise<ProjectBundle> {
      const { bundle } = await request<{ bundle: ProjectBundle }>(
        `/projects/${encodeURIComponent(id)}/export`,
      );
      return bundle;
    },

    async importProject(bundle: ProjectBundle): Promise<Project> {
      const { id } = await request<{ id: string }>("/projects", {
        method: "POST",
        body: JSON.stringify(bundle),
      });
      // The hosted project gets a server-owned id, so the returned project is
      // NOT the one that was sent — callers must navigate to the id from here.
      return { ...bundle.project, id };
    },

    /**
     * The raw editor's save. A stale `version` (or, with `eventCount`, a
     * journal that grew since the read) is the server's 412 and
     * surfaces as a `RemoteProviderError` with that status — the caller's cue
     * that someone else wrote since the editor was opened.
     */
    async replaceProject(projectId: string, bundle: ProjectBundle, { version, eventCount }: ReplaceProjectOptions) {
      const validator = eventCount === undefined ? version : `${version}.${eventCount}`;
      const result = await request<{ version: string }>(`/projects/${encodeURIComponent(projectId)}/bundle`, {
        method: "PUT",
        headers: { "if-match": `"${validator}"` },
        body: JSON.stringify(bundle),
      });
      return { version: result.version };
    },

    /**
     * Assessments and a positioning, recorded as journal events on the server
     * (`POST …/weighing/events`, docs/rfcs/weighing.md). The route stamps the
     * scorer from the session — a person — so nothing about provenance is sent
     * from here, and a refusal (422) surfaces with the server's reasons in its
     * message. The snapshot is not touched; the next project read folds the
     * events in, which is why the caller invalidates the project afterwards.
     */
    async appendWeighingEvents(projectId: string, inputs: readonly WeighingEventInput[]) {
      const result = await request<{ events: JournalEvent[] }>(
        `/projects/${encodeURIComponent(projectId)}/weighing/events`,
        { method: "POST", body: JSON.stringify({ events: inputs }) },
      );
      return result.events;
    },

    async readProject(id: string, options: ReadProjectOptions): Promise<ReadResult<ProjectBundle>> {
      try {
        const got = await conditionalGet<{ bundle: ProjectBundle; version: string }>(
          `/projects/${encodeURIComponent(id)}`,
          options,
        );
        if (got.status === "not-modified") return { status: "not-modified" };
        return { status: "fresh", value: got.body.bundle, etag: got.etag, version: got.body.version };
      } catch (err) {
        if (err instanceof RemoteProviderError && err.status === 404) return { status: "missing" };
        throw err;
      }
    },

    async readJournalStats(projectId: string, options: ReadProjectOptions): Promise<ReadResult<JournalStats>> {
      try {
        const got = await conditionalGet<{ stats: JournalStats }>(
          `/projects/${encodeURIComponent(projectId)}/journal/stats`,
          options,
        );
        if (got.status === "not-modified") return { status: "not-modified" };
        return { status: "fresh", value: got.body.stats, etag: got.etag };
      } catch (err) {
        if (err instanceof RemoteProviderError && err.status === 404) return { status: "missing" };
        throw err;
      }
    },

    async readJournalPage(projectId: string, options: ReadJournalPageOptions): Promise<ReadResult<JournalPage>> {
      const params = new URLSearchParams({ limit: String(options.limit) });
      if (options.before !== null) params.set("before", options.before);
      if (options.families && options.families.length > 0) params.set("families", options.families.join(","));
      try {
        const got = await conditionalGet<{ page: JournalPage }>(
          `/projects/${encodeURIComponent(projectId)}/journal/page?${params}`,
          options,
        );
        if (got.status === "not-modified") return { status: "not-modified" };
        return { status: "fresh", value: got.body.page, etag: got.etag };
      } catch (err) {
        if (err instanceof RemoteProviderError && err.status === 404) return { status: "missing" };
        throw err;
      }
    },

    async readJournal(projectId: string, options: ReadJournalOptions): Promise<ReadResult<JournalEvent[]>> {
      try {
        const got = await conditionalGet<{ journal: JournalEvent[] }>(
          journalPath(projectId, options.types),
          { etag: options.etag, signal: options.signal },
        );
        if (got.status === "not-modified") return { status: "not-modified" };
        return { status: "fresh", value: got.body.journal, etag: got.etag };
      } catch (err) {
        if (err instanceof RemoteProviderError && err.status === 404) return { status: "missing" };
        throw err;
      }
    },
  };
}
