"use client";

import { useId, useState } from "react";
import { CheckIcon, CopyIcon, KeyRoundIcon, Loader2Icon, Trash2Icon, TriangleAlertIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DEFAULT_SCOPES, SCOPE_OPTIONS, useTokensModel, type TokenRecord } from "@/components/settings/tokens-model";

/**
 * Agent-token management (db/migrations/007_api_tokens.sql).
 *
 * The one-time-secret rule is a UI responsibility as much as a server one: the
 * plaintext arrives in the mint response and exists nowhere else, ever. It is
 * rendered in a dismissable panel that says so plainly, because a user who
 * assumes they can come back for it later has effectively lost the token.
 *
 * GRACEFUL ABSENCE, matching components/auth/AuthButton.tsx: this renders
 * nothing until `useAuthStatus` confirms auth is configured, so the default
 * local-first deployment never shows a token surface it cannot serve.
 */

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        });
      }}
      aria-label="Copy token to clipboard"
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      <span>{copied ? "Copied" : "Copy"}</span>
    </Button>
  );
}

export function TokenManager() {
  const model = useTokensModel();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(DEFAULT_SCOPES);
  const scopeFieldId = useId();
  const { tokens, loadError, refresh, freshSecret, minting } = model;
  const status = { state: model.auth };
  const signedIn = model.auth === "signed-in";
  const formatDate = model.formatDate;
  const isExpired = (t: TokenRecord) => model.stateOf(t) === "expired";
  const revoke = model.revoke;
  async function mint() {
    if (await model.mint(name, scopes)) {
      setName("");
      setScopes(DEFAULT_SCOPES);
    }
  }

  // Hidden entirely when auth is unconfigured — the local-first default.
  if (status.state === "loading" || status.state === "unconfigured") return null;

  if (!signedIn) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Agent tokens</CardTitle>
          <CardDescription>Sign in to create tokens for the CLI and coding agents.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {freshSecret ? (
        <Card className="border-amber-500/50 bg-amber-500/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <TriangleAlertIcon className="size-4" />
              Copy this token now
            </CardTitle>
            <CardDescription>
              This is the only time it will be shown. It is stored hashed and cannot be recovered — if you lose it, revoke it and create
              another.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-muted px-3 py-2 font-mono text-sm">{freshSecret}</code>
            <CopyButton value={freshSecret} />
            <Button variant="ghost" size="sm" onClick={() => model.dismissSecret()}>
              Done
            </Button>
          </CardContent>
        </Card>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Create a token</CardTitle>
          <CardDescription>
            Give it to <code className="font-mono text-xs">arkaik</code> as <code className="font-mono text-xs">ARKAIK_TOKEN</code> so a
            coding agent can read and edit this account&rsquo;s projects.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Input
            placeholder="What is this token for? e.g. “laptop — arkaik repo”"
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
          <div className="flex flex-col gap-2">
            {/* `Label` + `Checkbox`, not a native <label> wrapping a native
                <input>: Radix's Checkbox is a <button>, which a wrapping label
                does not toggle — only the htmlFor/id pairing Radix forwards
                does. The box itself was previously unstyled, so it ignored the
                theme entirely (audit `shadcn-5`). */}
            {SCOPE_OPTIONS.map((scope) => (
              <Label key={scope.id} htmlFor={`${scopeFieldId}-${scope.id}`} className="items-start gap-2 text-sm font-normal">
                <Checkbox
                  id={`${scopeFieldId}-${scope.id}`}
                  className="mt-1"
                  checked={scopes.includes(scope.id)}
                  onCheckedChange={(checked) =>
                    setScopes((prev) => (checked === true ? [...prev, scope.id] : prev.filter((s) => s !== scope.id)))
                  }
                />
                <span>
                  <span className="font-medium">{scope.label}</span>
                  <span className="block text-xs text-muted-foreground">{scope.hint}</span>
                </span>
              </Label>
            ))}
          </div>
          <div>
            <Button onClick={() => void mint()} disabled={minting || !name.trim() || scopes.length === 0}>
              {minting ? <Loader2Icon className="animate-spin" /> : <KeyRoundIcon />}
              <span>Create token</span>
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Your tokens</CardTitle>
        </CardHeader>
        <CardContent>
          {/* The error branch comes FIRST, and deliberately outranks a stale
              list: whatever is on screen after a failed refresh is no longer
              known to be current, and a mint or a revoke that did not land is
              exactly when that matters. */}
          {loadError ? (
            <div className="flex flex-col items-start gap-2">
              <p className="text-sm text-destructive" role="status" aria-live="polite">
                {loadError}
              </p>
              <Button variant="outline" size="sm" onClick={() => void refresh()}>
                Try again
              </Button>
            </div>
          ) : tokens === null ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : tokens.length === 0 ? (
            <p className="text-sm text-muted-foreground">No tokens yet.</p>
          ) : (
            <ul className="flex flex-col divide-y">
              {tokens.map((token) => {
                const dead = token.revokedAt !== null || isExpired(token);
                return (
                  <li key={token.id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className={dead ? "text-muted-foreground line-through" : "font-medium"}>{token.name}</span>
                        <code className="font-mono text-xs text-muted-foreground">ark_{token.prefix}…</code>
                        {token.revokedAt ? <Badge variant="outline">Revoked</Badge> : null}
                        {!token.revokedAt && isExpired(token) ? <Badge variant="outline">Expired</Badge> : null}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                        <span>{token.scopes.join(", ") || "no scopes"}</span>
                        <span>Created {formatDate(token.createdAt)}</span>
                        <span>Last used {formatDate(token.lastUsedAt)}</span>
                        {token.expiresAt ? <span>Expires {formatDate(token.expiresAt)}</span> : null}
                      </div>
                    </div>
                    {token.revokedAt === null ? (
                      <Button variant="ghost" size="sm" onClick={() => void revoke(token)}>
                        <Trash2Icon />
                        <span>Revoke</span>
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
