/**
 * `RemoteStore` — the agent plane over a hosted project (docs/spec/mcp.md
 * § Non-Goals → "Hosted MCP / REST over Synk projects", now built).
 *
 * The tool catalog does not change. `tools.ts` is written against the `Store`
 * interface and knows nothing about where the graph lives, so `list_nodes`,
 * `get_node`, `create_node` and the rest are literally the same code against a
 * repo file or an account. That is the point: local and remote cannot drift,
 * because there is only one implementation of each tool.
 *
 * What differs is only what a `Store` is for:
 *  - `load()` is two HTTP reads (snapshot + journal) instead of two file reads;
 *  - `persist()` posts the ops to `POST /api/graph/projects/{id}/mutations`,
 *    where the SERVER runs `applyOps` and `validateBundle` inside a row-locked
 *    transaction. The refusal semantics are identical because it is the same
 *    validator — the gate simply lives on the other side of the wire.
 *
 * A consequence worth stating: this store sends OPS, not a mutated graph. The
 * server recomputes the result under its own lock, so two agents editing one
 * project cannot clobber each other the way "read, mutate locally, write back"
 * would allow.
 */

import {
  validateBundle,
  type EventInput,
  type JournalEvent,
  type Project,
  type ValidationFinding,
  type ValidationResult,
  type WeighingEventInput,
} from "@arkaik/schema";

import type { HostedQualityInput, LoadedGraph, QualityEventRefusal, Store, UploadedAsset, WriteResult } from "./store";

/** Events written through this store are attributed to the agent plane. */
export const REMOTE_ACTOR = "arkaik-agent";

export interface RemoteStoreOptions {
  baseUrl: string;
  projectId: string;
  token: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

export function createRemoteStore(options: RemoteStoreOptions): Store {
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const base = options.baseUrl.replace(/\/+$/, "");
  const projectPath = `${base}/api/graph/projects/${encodeURIComponent(options.projectId)}`;

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await doFetch(`${projectPath}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${options.token}`,
        ...(init?.headers ?? {}),
      },
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error(describeFailure(res.status, body)) as Error & { status: number; body: unknown };
      err.status = res.status;
      err.body = body;
      throw err;
    }
    return body as T;
  }

  // The last body each read path answered, with the validator it came with.
  // Kept as TEXT and parsed per load: tools mutate what `load()` returns, so a
  // shared parsed object would carry one call's refused edit into the next.
  const lastRead = new Map<string, { etag: string; text: string }>();

  /**
   * A GET that revalidates. Every tool call loads, and the reads are the whole
   * bundle and the whole journal — unconditional, one agent session pulled
   * them hundreds of times over and exhausted the hosted database's transfer
   * quota. The routes answer a matching `If-None-Match` with a bodiless 304
   * without the snapshot leaving Postgres, so asking costs nearly nothing.
   */
  async function read<T>(path: string): Promise<T> {
    const cached = lastRead.get(path);
    const res = await doFetch(`${projectPath}${path}`, {
      headers: {
        authorization: `Bearer ${options.token}`,
        ...(cached ? { "if-none-match": cached.etag } : {}),
      },
    });
    if (res.status === 304 && cached) return JSON.parse(cached.text) as T;
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Left null: describeFailure falls back to the status.
    }
    if (!res.ok) {
      const err = new Error(describeFailure(res.status, body)) as Error & { status: number; body: unknown };
      err.status = res.status;
      err.body = body;
      throw err;
    }
    const etag = res.headers.get("etag");
    if (etag) lastRead.set(path, { etag, text });
    else lastRead.delete(path);
    return body as T;
  }

  /**
   * POST the backlog events (idea.proposed, request.filed) to `/journal` and
   * return what the server recorded — the ids there are the ones a later
   * `qualify_signal` / `promote_signal` names as `signal_id`.
   *
   * A server from before this route answers the POST with a 405 (the journal
   * route only had a GET); that is refused loudly, naming the fix, rather than
   * dropped.
   */
  async function appendBacklog(inputs: readonly EventInput[]): Promise<WriteResult> {
    if (inputs.length === 0) return { ok: true, warnings: [], events: [] };
    const refused = (rule: string, message: string): WriteResult => ({
      ok: false,
      errors: [{ path: "", rule, message, severity: "error" }],
      warnings: [],
    });
    try {
      const result = await request<{ events: JournalEvent[]; warnings?: ValidationFinding[] }>("/journal", {
        method: "POST",
        body: JSON.stringify({ events: inputs.map((input) => ({ ...input.payload, type: input.type })) }),
      });
      return { ok: true, warnings: result.warnings ?? [], events: result.events ?? [] };
    } catch (err) {
      const e = err as Error & {
        status?: number;
        body?: { error?: string; message?: string; refusals?: { index: number; reason: string; detail?: string }[] } | null;
      };
      if (e.status === 405) {
        return refused(
          "remote-unsupported",
          "This hosted server does not accept journal-only events (idea.proposed, request.filed) yet — it predates POST …/journal. Update the server, or run against a repo bundle.",
        );
      }
      // 400 is a shape the server would not parse, 422 a refusal per entry:
      // both map onto the file store's refusal shape, one error per entry.
      if (e.status === 422 && e.body?.refusals?.length) {
        return {
          ok: false,
          errors: e.body.refusals.map((r) => ({
            path: `events[${r.index}]`,
            rule: r.reason,
            message: r.detail ?? r.reason,
            severity: "error" as const,
          })),
          warnings: [],
        };
      }
      if (e.status === 400 || e.status === 422) {
        return refused(e.body?.error ?? "journal-refused", e.body?.message ?? e.message);
      }
      throw err;
    }
  }

  return {
    async load(): Promise<LoadedGraph> {
      // Two reads rather than one /export: the journal can be large and most
      // tool calls never look at it, but `get_changelog` and the timeline
      // projections do — so it is fetched, just not merged into the snapshot.
      const [{ bundle }, { journal }] = await Promise.all([
        read<{ bundle: Record<string, unknown> }>(""),
        read<{ journal: JournalEvent[] }>("/journal"),
      ]);

      const nodes = (bundle.nodes ?? []) as unknown[];
      const edges = (bundle.edges ?? []) as unknown[];
      const folded = { ...bundle, journal };

      // `loaded` is a real BundleValidation, not a look-alike. It used to carry
      // only the fields the read tools touch (bundle/nodes/edges/journal) behind
      // a cast, and `validate_bundle` — the one read tool that reads `result` /
      // `valid` / `sidecarFindings` — crashed on the missing `result` (#303).
      // A shape the type system was told to stop checking is exactly where that
      // kind of drift hides, so the cast is gone and every field is populated.
      //
      // The findings are computed HERE rather than asked of the server: hosted
      // mode fetches the whole bundle plus its journal, so this runs the same
      // `validateBundle` over the same graph the server validated — one
      // validator, one verdict, whichever side of the wire the graph lives on.
      //
      // Lazily, though: every tool call loads, and only `validate_bundle` ever
      // looks, so `list_nodes` must not pay for a full validator pass.
      let validation: ValidationResult | undefined;
      const validate = () => (validation ??= validateBundle(folded));

      return {
        loaded: {
          bundle: folded,
          nodes,
          edges,
          journal,
          sidecarLoaded: false,
          // Nothing was folded in from a JSONL sidecar or a compaction archive,
          // so there are no line findings — hosted journals arrive already
          // parsed, and compaction is a repo-mode concern.
          sidecarFindings: [],
          archivesLoaded: [],
          archiveFindings: [],
          get result(): ValidationResult {
            return validate();
          },
          get valid(): boolean {
            return validate().errors.length === 0;
          },
        },
        nodes,
        edges,
        project: bundle.project as Project,
        journal,
      };
    },

    // For a graph change, `inputs` is deliberately not sent: the server derives
    // its own events from the ops it applies, so that the events stored
    // alongside a graph are always the ones that produced it — a client cannot
    // describe a change differently from how it was made.
    //
    // A journal-only tool (propose_idea, file_request) has no ops and nothing
    // to derive from, so its inputs ARE the write: they go to the journal's
    // append route, which stamps the envelope and checks them server-side.
    async persist(_graph, next, inputs): Promise<WriteResult> {
      const ops = next.ops;
      if (!ops || ops.length === 0) return appendBacklog(inputs);

      try {
        const result = await request<{
          version: string;
          events: JournalEvent[];
          warnings: ValidationFinding[];
        }>("/mutations", { method: "POST", body: JSON.stringify({ ops }) });
        return { ok: true, warnings: result.warnings ?? [], events: result.events ?? [] };
      } catch (err) {
        const e = err as Error & { status?: number; body?: { errors?: ValidationFinding[]; message?: string; code?: string } };
        // 422 is the server's refusal — either validator findings or a refused
        // op. Both map onto the same shape the file store returns, so the tool
        // layer reports them identically whichever side produced them.
        if (e.status === 422) {
          return {
            ok: false,
            errors: e.body?.errors ?? [
              { path: "", rule: e.body?.code ?? "mutation-refused", message: e.body?.message ?? e.message, severity: "error" },
            ],
            warnings: [],
          };
        }
        throw err;
      }
    },

    describe() {
      return `hosted project: ${options.projectId} at ${base}`;
    },

    // `quality.finding.*` events do not fold through `applyOps` — a finding
    // isn't a node or edge — so they get their own endpoint rather than riding
    // `/mutations`. And unlike `persist`, there is no client-side gate at all:
    // whether a finding is still open is a post-fold read of the journal, and
    // the server holds that journal. Sending an "open" guess from here could
    // only be stale the moment two sessions race, so this method does no
    // checking of its own — it forwards the inputs and lets the server's
    // post-fold verdict be the only one that counts. This route is
    // deliberately UNLOCKED, unlike `/mutations` — no row lock serializes two
    // posts — which is exactly why a dropped response is ambiguous and a
    // caller (`kritik_matrix record=true`) needs a retry path rather than a
    // guarantee that a refusal here means nothing was written.
    // The body is the raw image, never JSON: the server decides its type from
    // the bytes, so the declared content type is deliberately the neutral one.
    async uploadAsset(bytes: Uint8Array): Promise<UploadedAsset> {
      const body = await request<UploadedAsset>("/assets", {
        method: "POST",
        body: bytes as Uint8Array<ArrayBuffer>,
        headers: { "content-type": "application/octet-stream" },
      });
      if (typeof body?.url !== "string" || typeof body?.id !== "string") {
        throw new Error("The server answered the upload without an asset url — is this deployment older than hosted screenshot storage?");
      }
      return body;
    },

    async appendQualityEvents(inputs: readonly HostedQualityInput[]): Promise<JournalEvent[]> {
      try {
        const result = await request<{ events: JournalEvent[] }>("/quality/events", {
          method: "POST",
          body: JSON.stringify({ events: inputs }),
        });
        return result.events;
      } catch (err) {
        const e = err as Error & {
          status?: number;
          body?: { error?: string; reason?: string; refusals?: QualityEventRefusal[] };
        };
        if (e.status === 422 && e.body?.error === "refused") {
          const refusals = e.body.refusals;
          // A score or a scoped completion names no finding — fall back to
          // the entry's position, and append the server's `detail` (the
          // "what to do instead" half of the refusal) after an em dash.
          const detail = refusals
            ? refusals.map((r) => `${r.finding_id ?? `entry ${r.index}`}: ${r.reason}${r.detail ? ` — ${r.detail}` : ""}`).join("; ")
            : (e.body.reason ?? "refused");
          const rejection = new Error(`Quality events refused — ${detail}`) as Error & { refusals?: QualityEventRefusal[] };
          // Carried structured, not just baked into the message: a retry
          // (kritik_matrix record=true) needs to tell "already recorded — the
          // earlier attempt landed" apart from every other refusal by reason
          // code, which a formatted string can't be pattern-matched as
          // reliably as.
          if (refusals) rejection.refusals = refusals;
          throw rejection;
        }
        throw err;
      }
    },

    // The weighing twin of the method above, and simpler: there is no
    // retry-after-a-dropped-response story, because an assessment is
    // latest-wins per cell and scorer kind — sending it twice is the same write.
    // The server stamps the scorer (a token is an agent) and the basis, so
    // nothing about provenance travels from here, and a refusal names each
    // entry's `index`, `reason` and `detail`.
    async appendWeighingEvents(inputs: readonly WeighingEventInput[]): Promise<JournalEvent[]> {
      try {
        const result = await request<{ events: JournalEvent[] }>("/weighing/events", {
          method: "POST",
          body: JSON.stringify({ events: inputs }),
        });
        return result.events;
      } catch (err) {
        const e = err as Error & {
          status?: number;
          body?: { error?: string; refusals?: { index: number; reason: string; detail?: string }[] };
        };
        if (e.status === 422 && e.body?.error === "refused" && e.body.refusals) {
          const detail = e.body.refusals.map((r) => `entry ${r.index}: ${r.reason}${r.detail ? ` — ${r.detail}` : ""}`).join("; ");
          // Carried structured, as `appendQualityEvents` does, so a tool can answer with the same
          // `refusals` a repo refusal carries and an agent branches on one shape.
          throw Object.assign(new Error(`Weighing events refused — ${detail}`), { refusals: e.body.refusals });
        }
        throw err;
      }
    },
  };
}

function describeFailure(status: number, body: unknown): string {
  const b = body as { error?: string; message?: string } | null;
  if (status === 401) return "Unauthorized — check ARKAIK_TOKEN (create one at /settings/tokens).";
  if (status === 403) return `Forbidden — ${b?.message ?? b?.error ?? "the token lacks the required scope"}.`;
  if (status === 404) return "Project not found — check the project id, or that the token's account owns it.";
  return b?.message ?? b?.error ?? `Request failed (${status}).`;
}

export type { EventInput };
