import type { JournalFamilyId, JournalPage, MutationOp, ReleaseEventCount, WeighingEventInput } from "@arkaik/schema";

import type { Node, Edge, Project, ProjectBundle, JournalEvent } from "./types";
import type { ProjectAnatomy } from "./project-anatomy";

/**
 * What a project listing needs, without loading every project's whole graph.
 *
 * `listProjects()` used to return full `ProjectBundle`s, which meant the
 * projects page read every node, edge, and journal event of every project just
 * to render titles and counts. That is merely wasteful against IndexedDB and
 * untenable against a server — so the listing now carries counts instead of
 * contents.
 */
/**
 * What the signed-in user may do to a hosted project: `owner` writes it,
 * `viewer` reads a project another user shared read-only. `sharedBy` is the
 * inviter's name and rides only on a viewer's answer.
 */
export type ProjectAccessInfo = { access: "owner" | "viewer"; sharedBy?: string };

export interface ProjectSummary {
  project: Project;
  nodeCount: number;
  edgeCount: number;
  /** True when the project lives in the account rather than in this browser. */
  hosted: boolean;
  /** True for the built-in public seed project (the Arkaik self-map, cycle 4). */
  seed?: boolean;
  /**
   * What the graph is made of and how alive its journal is — drawn on the
   * project's card (lib/data/project-anatomy.ts). Absent when a backend could
   * not say; the card then draws without it.
   */
  anatomy?: ProjectAnatomy;
  /**
   * Hosted listings only: `viewer` for a project shared with the user
   * read-only, `owner` for their own. Absent on local and seed rows (always
   * the user's own) and on a server that predates sharing.
   */
  access?: ProjectAccessInfo["access"];
  /** Only on a `viewer` row: who shared the project. */
  sharedBy?: string;
}

/**
 * What `applyMutations` hands back once the batch has committed.
 *
 * `nodes`/`edges` are the whole graph after the write — the shape every backend
 * already produced. The two optional fields exist for the query cache
 * (`lib/data/project-queries.ts`), which writes this result straight into its
 * project entry instead of re-reading the project:
 *
 * - `version` — the server's strong version after the write. Only the hosted
 *   backend has one; the cache uses it to drop a write-back that belongs to an
 *   older request than the one already applied (two hosted POSTs are routinely
 *   in flight together). Local and seed leave it out: Dexie transactions and
 *   the in-memory sandbox serialize, so their results resolve in commit order.
 * - `events` — exactly the journal events this write appended, in the order
 *   they were appended, so the cache can extend its journal entries without
 *   re-downloading the whole journal. A backend that cannot say what it
 *   appended leaves it out and the cache marks its journal entries stale.
 */
export interface MutationResult {
  nodes: Node[];
  edges: Edge[];
  version?: string;
  events?: JournalEvent[];
}

/**
 * What a conditional read answers (docs/data-layer.md § Providers).
 *
 * - `fresh` — the backend produced a body; `etag` is the validator to send
 *   next time (`null` when the backend has none), `version` the server's
 *   strong version when it reports one.
 * - `not-modified` — the validator the caller sent still matches, so the
 *   caller's previous value is the current one. No value travels: the query
 *   cache already holds it, and a provider-side memo would only duplicate
 *   every bundle the tab has visited.
 * - `missing` — the project is not there or not the caller's (the same
 *   `undefined` `getProject` answers).
 */
export type ReadResult<T> =
  | { status: "fresh"; value: T; etag: string | null; version?: string }
  | { status: "not-modified" }
  | { status: "missing" };

export interface ReadProjectOptions {
  /** The validator from the previous read, or `null` for an unconditional one. */
  etag: string | null;
  signal?: AbortSignal;
}

export interface JournalProjection {
  /**
   * The event types to read, or `null`/absent for the whole journal. Every
   * backend honours it: the remote one as `?types=`, the local and seed ones
   * as an in-memory filter. Order is always server order, never the order the
   * types were asked in.
   */
  types?: readonly string[] | null;
}

export interface ReadJournalOptions extends ReadProjectOptions, JournalProjection {}

export interface DataProvider {
  getProject(id: string): Promise<ProjectBundle | undefined>;
  listProjects(): Promise<ProjectSummary[]>;
  saveProject(bundle: ProjectBundle): Promise<void>;
  archiveProject(id: string): Promise<void>;

  /**
   * The user's access to a project. Local and seed projects are always the
   * user's own (`owner`); the hosted provider asks the server and answers
   * `undefined` for a project the user cannot read at all (a stranger, or a
   * reader whose share was revoked — the server answers both with a 404).
   */
  getProjectAccess(id: string): Promise<ProjectAccessInfo | undefined>;

  getNodes(projectId: string): Promise<Node[]>;
  getEdges(projectId: string): Promise<Edge[]>;
  /**
   * The embedded journal events for a project, or `[]` when the bundle carries
   * none (Level 0/1, or history stripped for publish). The browser app reads
   * only the embedded journal; repo `.jsonl` sidecar loading is a CLI/M3
   * concern (docs/spec/journal.md § Storage Shapes).
   */
  getJournal(projectId: string, options?: JournalProjection): Promise<JournalEvent[]>;

  /**
   * Mutators all take `projectId` explicitly, including the ones whose subject
   * id would seem to be enough.
   *
   * The local provider could get away without it — it scans every project in
   * IndexedDB to find the one holding a node id. A remote provider cannot scan,
   * and a routing provider cannot even tell which backend to ask. Passing the
   * project makes the contract honest, removes the scan, and is free at every
   * call site: the hooks are already constructed as `useNodes(projectId)`.
   */
  createNode(node: Node): Promise<Node>;
  updateNode(projectId: string, id: string, patch: Partial<Omit<Node, "id" | "project_id">>): Promise<Node>;
  deleteNode(projectId: string, id: string): Promise<void>;
  deleteNodes(projectId: string, ids: string[]): Promise<void>;

  createEdge(edge: Edge): Promise<Edge>;
  deleteEdge(projectId: string, id: string): Promise<void>;

  /**
   * Apply several mutations atomically — all of them commit, or none do.
   *
   * The single-op methods above cannot express "create this node AND this edge
   * together", which forces callers into a create-then-create sequence with a
   * hand-rolled rollback when the second half fails. A batch removes that whole
   * class of half-written state. A remote provider sends one request; the local
   * one runs a single IndexedDB transaction.
   *
   * The result carries the whole graph after the write plus, when the backend
   * knows them, the server `version` and the journal `events` it appended —
   * see {@link MutationResult} for what each is for.
   */
  applyMutations(projectId: string, ops: MutationOp[]): Promise<MutationResult>;

  exportProject(id: string): Promise<ProjectBundle>;
  importProject(bundle: ProjectBundle): Promise<Project>;

  /**
   * Conditional reads — OPTIONAL, because only a backend with a server
   * validator has a reason to implement them (the remote provider sends
   * `If-None-Match` and understands a 304). The query cache reads through
   * these, passing the validator it stored, and keeps its previous entry on
   * `not-modified`.
   *
   * THE ROUTING PROVIDER OWNS THE FALLBACK. `getProvider()` always answers
   * with the router, and the router implements both methods for every
   * project: it forwards to a backend that has them and otherwise wraps that
   * backend's `getProject`/`getJournal` as a `fresh` read with `etag: null`.
   * So a caller reading through `getProvider()` may call these
   * unconditionally; only a bare local or seed provider lacks them.
   */
  readProject?(id: string, options: ReadProjectOptions): Promise<ReadResult<ProjectBundle>>;
  readJournal?(projectId: string, options: ReadJournalOptions): Promise<ReadResult<JournalEvent[]>>;

  /**
   * The journal's aggregate — its size and each release's event count — for
   * the Overview, which used to download the whole journal to count it.
   * REQUIRED, unlike the conditional reads above, because every backend can
   * answer it and only one of them cheaply: the remote provider asks
   * `GET …/journal/stats` (conditional, with a validator), while the local
   * and seed providers count the journal they already hold in memory
   * (`journalStatsOf`, `etag: null`). A project that does not exist is
   * `missing`, like the project read.
   */
  readJournalStats(projectId: string, options: ReadProjectOptions): Promise<ReadResult<JournalStats>>;

  /**
   * One page of the journal, newest first in `(ts, id)` order — the History
   * page's read (`pageJournal` in @arkaik/schema). REQUIRED for the same
   * reason as the stats: the remote provider asks `GET …/journal/page`
   * (conditional, with a per-page validator), and the local and seed
   * providers page the journal they hold in memory with `etag: null`. A
   * project that does not exist is `missing`.
   */
  readJournalPage(projectId: string, options: ReadJournalPageOptions): Promise<ReadResult<JournalPage>>;

  /**
   * Replace a project's whole bundle — snapshot and journal — in place,
   * refused unless the stored version is still `options.version`. OPTIONAL
   * like the conditional reads: only the remote provider has a version to
   * guard on (`PUT …/bundle`, whose `If-Match` is mandatory). A local or seed
   * project's raw save is still `importProject`, which already replaces in
   * place there. The router forwards this to a backend that has it and
   * throws for one that does not — it never falls back to an import, which
   * would land a hosted bundle in IndexedDB.
   */
  replaceProject?(projectId: string, bundle: ProjectBundle, options: ReplaceProjectOptions): Promise<{ version: string }>;

  /**
   * Record assessments, or a positioning, as journal events (docs/rfcs/weighing.md)
   * — OPTIONAL, because the public seed sandbox has no journal to keep them in.
   * The local provider appends to its journal row; the remote one posts to
   * `POST …/weighing/events`. Both run the schema's `planWeighingEvents` gate,
   * stamp the scorer from who is writing (a browser session is a person), and
   * leave the snapshot alone: `getProject` folds the events over the stored
   * section. Resolves to the events that were appended, and rejects with the
   * refusal's reasons when the gate says no — all or nothing.
   *
   * The router refuses for a backend without it; it never falls back to a graph
   * mutation, because an assessment is not one.
   */
  appendWeighingEvents?(projectId: string, inputs: readonly WeighingEventInput[]): Promise<JournalEvent[]>;
}

export interface ReadJournalPageOptions extends ReadProjectOptions {
  /** The previous page's `next`, or `null` for the newest page. */
  before: string | null;
  limit: number;
  /** Only these History families; `null` for every event. */
  families: readonly JournalFamilyId[] | null;
}

/** What `readJournalStats` answers — the hosted route's `stats` body. */
export interface JournalStats {
  /** Every event in the journal. */
  total: number;
  /** Each tagged release's changelog size, oldest release first. */
  releases: ReleaseEventCount[];
}

export interface ReplaceProjectOptions {
  /** The server version the replacement was edited from — sent as `If-Match`. */
  version: string;
  /**
   * How many journal events the edited bundle was read with. When given, the
   * `If-Match` names it too (`"<version>.<eventCount>"`), so an event appended
   * after the read — which does not bump the version — refuses the save
   * instead of being deleted by it.
   */
  eventCount?: number;
}
