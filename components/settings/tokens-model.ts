"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { useAuthStatus } from "@/lib/hooks/useAuthStatus";

/**
 * Agent tokens as a model (db/migrations/007_api_tokens.sql). Everything that
 * talks to the server, and every rule about a token's state, lives here; the
 * sections only render it.
 *
 * The one-time-secret rule: the plaintext arrives in the mint response and
 * exists nowhere else, ever. `freshSecret` holds it until the reader says Done.
 *
 * A failed read is NOT an empty list (audit `quality-frontend-5`, #362): an
 * empty list is a fact about the account, a failed read is the absence of any
 * fact. `loadError` outranks a stale `tokens` list.
 */

/** Mirrors TOKEN_SCOPES in lib/services/tokens.ts; the server re-validates. */
export const SCOPE_OPTIONS = [
  { id: "graph:read", label: "Read graph", hint: "List and inspect nodes, edges, and journal", narrow: false },
  { id: "graph:write", label: "Write graph", hint: "Create, update, and delete nodes and edges", narrow: false },
  { id: "synk", label: "Synk backups", hint: "Read and write project backups", narrow: false },
  {
    id: "quality:append",
    label: "Append quality signals",
    hint: "Record a tripped Kritik signal — nothing else: no reads, no graph writes",
    narrow: true,
  },
  {
    id: "release:append",
    label: "Mark acceptances live",
    hint: "Record that an acceptance went live on one platform — nothing else: no reads, no other writes",
    narrow: true,
  },
  {
    id: "screenshot:append",
    label: "Record screenshots",
    hint: "Post screenshot URLs for views and acceptances — nothing else: no reads, no status writes",
    narrow: true,
  },
] as const;
export type ScopeOption = (typeof SCOPE_OPTIONS)[number];

export const DEFAULT_SCOPES = ["graph:read", "graph:write"];

export interface TokenRecord {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export type TokenState = "live" | "revoked" | "expired";

export interface TokensModel {
  /** `unconfigured`: render nothing at all (local-first). `signed-out`: invite to sign in. */
  auth: "loading" | "unconfigured" | "signed-out" | "signed-in";
  /** `null` while the first read is in flight. */
  tokens: TokenRecord[] | null;
  /** Set when the last read failed; outranks `tokens`. */
  loadError: string | null;
  refresh: () => Promise<void>;
  scopeOptions: readonly ScopeOption[];
  defaultScopes: string[];
  /** Mints; resolves true on success (the form then resets). Toasts its own errors. */
  mint: (name: string, scopes: string[]) => Promise<boolean>;
  minting: boolean;
  /** The plaintext of the token just minted — shown once. */
  freshSecret: string | null;
  dismissSecret: () => void;
  /** Revokes after no confirmation (the shipped behaviour). Toasts its own result. */
  revoke: (token: TokenRecord) => Promise<void>;
  stateOf: (token: TokenRecord) => TokenState;
  /** "Nov 28, 2026", "—" for null. */
  formatDate: (iso: string | null) => string;
  /** The display form of a token's prefix: `ark_<prefix>…`. */
  display: (token: TokenRecord) => string;
  scopeLabel: (scopeId: string) => string;
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function useTokensModel(): TokensModel {
  const status = useAuthStatus();
  const [tokens, setTokens] = useState<TokenRecord[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [minting, setMinting] = useState(false);
  const [freshSecret, setFreshSecret] = useState<string | null>(null);
  const signedIn = status.state === "signed-in";

  const refresh = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await fetch("/api/tokens");
      if (!res.ok) {
        setLoadError(`Unable to load your tokens (HTTP ${res.status}).`);
        return;
      }
      const body = (await res.json()) as { tokens: TokenRecord[] };
      setTokens(body.tokens);
    } catch (err) {
      console.error("[TokenManager] Failed to load tokens:", err);
      setLoadError(err instanceof Error ? err.message : "Unable to load your tokens.");
    }
  }, []);

  useEffect(() => {
    if (signedIn) void refresh();
  }, [signedIn, refresh]);

  async function mint(name: string, scopes: string[]): Promise<boolean> {
    if (!name.trim() || scopes.length === 0) return false;
    setMinting(true);
    try {
      const res = await fetch("/api/tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim(), scopes }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
        toast.error(body.message ?? body.error ?? "Could not create the token.");
        return false;
      }
      const body = (await res.json()) as { secret: string };
      setFreshSecret(body.secret);
      await refresh();
      return true;
    } catch (err) {
      console.error("[TokenManager] Failed to create token:", err);
      toast.error("Could not create the token.");
      return false;
    } finally {
      setMinting(false);
    }
  }

  async function revoke(token: TokenRecord) {
    try {
      const res = await fetch(`/api/tokens/${encodeURIComponent(token.id)}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) {
        toast.error("Could not revoke the token.");
        return;
      }
      toast.success(`Revoked “${token.name}”.`);
      await refresh();
    } catch (err) {
      console.error("[TokenManager] Failed to revoke token:", err);
      toast.error("Could not revoke the token.");
    }
  }

  return {
    auth: status.state,
    tokens,
    loadError,
    refresh,
    scopeOptions: SCOPE_OPTIONS,
    defaultScopes: DEFAULT_SCOPES,
    mint,
    minting,
    freshSecret,
    dismissSecret: () => setFreshSecret(null),
    revoke,
    stateOf: (t) =>
      t.revokedAt !== null ? "revoked" : t.expiresAt !== null && new Date(t.expiresAt).getTime() <= Date.now() ? "expired" : "live",
    formatDate,
    display: (t) => `ark_${t.prefix}…`,
    scopeLabel: (id) => SCOPE_OPTIONS.find((s) => s.id === id)?.label ?? id,
  };
}
