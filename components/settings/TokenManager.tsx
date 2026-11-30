"use client";

import { useEffect, useRef, useState } from "react";
import { CheckIcon, ClockIcon, CopyIcon, KeyRoundIcon, Loader2Icon, ShieldCheckIcon, Trash2Icon, XIcon } from "lucide-react";

import { ExpressiveShape } from "@/components/arkademy/ExpressiveShape";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ST_FONT, StMark, useStCopy } from "@/components/settings/settings-kit";
import { useTokensModel, type TokenRecord, type TokensModel } from "@/components/settings/tokens-model";
import { cn } from "@/lib/utils";

/**
 * Agent-token management (db/migrations/007_api_tokens.sql): the one-time
 * secret, the mint form and the list. Every write goes through the model —
 * `mint(name, scopes)`, `revoke(token)`, `dismissSecret()`.
 *
 * The one-time-secret rule is a UI responsibility as much as a server one: the
 * plaintext arrives in the mint response and exists nowhere else, ever. Its
 * moment is made an event (a burst, focus on Copy) and says so plainly,
 * because a user who assumes they can come back for it later has effectively
 * lost the token.
 *
 * GRACEFUL ABSENCE, matching components/auth/AuthButton.tsx: this renders
 * nothing until `useAuthStatus` confirms auth is configured, so the default
 * local-first deployment never shows a token surface it cannot serve.
 */

/* ═════════ secret ═════════ */

const SHOWN_ONCE =
  "This is the only time it will be shown. It is stored hashed and cannot be recovered — if you lose it, revoke it and create another.";

function SecretActions({ model, secret, large }: { model: TokensModel; secret: string; large?: boolean }) {
  const { copied, copy } = useStCopy(secret);
  const copyRef = useRef<HTMLButtonElement>(null);
  // The moment is for keyboards too: focus lands on the one thing to do.
  useEffect(() => copyRef.current?.focus({ preventScroll: true }), []);
  return (
    <div className="st-secret-actions">
      <button
        ref={copyRef}
        type="button"
        className={cn("st-btn st-btn--filled", large && "st-btn--l")}
        onClick={copy}
        aria-label="Copy token to clipboard"
        data-copied={copied ? "" : undefined}
      >
        {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
        <span>{copied ? "Copied" : "Copy token"}</span>
      </button>
      <button type="button" className={cn("st-btn st-btn--tonal", large && "st-btn--l")} onClick={() => model.dismissSecret()}>
        <span>Done</span>
      </button>
      <span className="st-sr" role="status">
        {copied ? "Token copied to the clipboard." : ""}
      </span>
    </div>
  );
}

/** An eruption: a burst springs out, confetti shapes fly, the secret sits in an inverse well. */
function BurstSecret({ model, secret }: { model: TokensModel; secret: string }) {
  return (
    <div className={cn("st-secret st-secret--burst", ST_FONT)} data-st-hue="tonal" role="group" aria-label="Your new token">
      <div className="st-secret-stage" aria-hidden="true">
        <ExpressiveShape shape="sunny" className="st-secret-sun" />
        <KeyRoundIcon className="st-secret-key" />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <ExpressiveShape key={i} shape={i % 2 ? "cookie9" : "clover4"} className="st-confetti" />
        ))}
      </div>
      <div className="st-secret-body">
        <p className="st-secret-title">Copy this token now</p>
        <p className="st-secret-once">{SHOWN_ONCE}</p>
        <code className="st-secret-code">{secret}</code>
        <SecretActions model={model} secret={secret} large />
      </div>
    </div>
  );
}

/* ═════════ mint ═════════ */

const MINT_COPY = "Give it to arkaik as ARKAIK_TOKEN so a coding agent can read and edit this account’s projects.";

function useMintForm(model: TokensModel) {
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(model.defaultScopes);
  const can = !model.minting && name.trim().length > 0 && scopes.length > 0;
  const submit = async () => {
    if (!can) return;
    if (await model.mint(name, scopes)) {
      setName("");
      setScopes(model.defaultScopes);
    }
  };
  const toggle = (id: string, on: boolean) =>
    setScopes((prev) => (on ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((s) => s !== id)));
  return { name, setName, scopes, setScopes, can, submit, toggle };
}

function CreateButton({ model, can, submit, large }: { model: TokensModel; can: boolean; submit: () => void; large?: boolean }) {
  return (
    <button type="button" className={cn("st-btn st-btn--filled", large && "st-btn--l")} disabled={!can} onClick={() => void submit()}>
      {model.minting ? <Loader2Icon className="st-spin" aria-hidden="true" /> : <KeyRoundIcon aria-hidden="true" />}
      <span>Create token</span>
    </button>
  );
}

function NameField({ value, onChange, onEnter }: { value: string; onChange: (v: string) => void; onEnter: () => void }) {
  return (
    <input
      className="st-input"
      aria-label="Token name"
      placeholder="What is this token for? e.g. “laptop — arkaik repo”"
      value={value}
      maxLength={100}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onEnter();
      }}
    />
  );
}

/** A scope as a selectable tile: a native checkbox under a tonal card. */
function ScopeTile({
  scope,
  checked,
  onChange,
}: {
  scope: TokensModel["scopeOptions"][number];
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="st-scope" data-on={checked ? "" : undefined} data-narrow={scope.narrow ? "" : undefined}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="st-scope-tick" aria-hidden="true">
        <CheckIcon />
      </span>
      <span className="st-scope-text">
        <span className="st-scope-label">{scope.label}</span>
        <span className="st-scope-hint">{scope.hint}</span>
      </span>
    </label>
  );
}

function ScopeGroups({ model, scopes, toggle }: { model: TokensModel; scopes: string[]; toggle: (id: string, on: boolean) => void }) {
  const wide = model.scopeOptions.filter((s) => !s.narrow);
  const narrow = model.scopeOptions.filter((s) => s.narrow);
  return (
    <>
      {wide.length ? (
        <fieldset className="st-scopes">
          <legend>What can it do?</legend>
          <div className="st-scope-grid">
            {wide.map((s) => (
              <ScopeTile key={s.id} scope={s} checked={scopes.includes(s.id)} onChange={(on) => toggle(s.id, on)} />
            ))}
          </div>
        </fieldset>
      ) : null}
      {narrow.length ? (
        <fieldset className="st-scopes st-scopes--narrow">
          <legend>
            <ShieldCheckIcon aria-hidden="true" />
            <span>Narrow, append-only — safe for CI</span>
          </legend>
          <div className="st-scope-grid">
            {narrow.map((s) => (
              <ScopeTile key={s.id} scope={s} checked={scopes.includes(s.id)} onChange={(on) => toggle(s.id, on)} />
            ))}
          </div>
        </fieldset>
      ) : null}
    </>
  );
}

function ScopeSummary({ model, scopes }: { model: TokensModel; scopes: string[] }) {
  return (
    <p className="st-mint-sum" aria-live="polite">
      {scopes.length === 0 ? "Pick at least one thing it may do." : `Can: ${scopes.map((s) => model.scopeLabel(s)).join(", ")}`}
    </p>
  );
}

function MintHead() {
  return (
    <div className="st-mint-head">
      <StMark id="tokens" icon={KeyRoundIcon} size="m" />
      <div>
        <p className="st-mint-title">Create a token</p>
        <p className="st-mint-copy">{MINT_COPY}</p>
      </div>
    </div>
  );
}

/** The full form: name, then scopes as tiles in two groups, then one big Create. */
function ComposeMint({ model }: { model: TokensModel }) {
  const f = useMintForm(model);
  return (
    <div className={cn("st-mint st-mint--compose", ST_FONT)} data-st-hue="tonal">
      <MintHead />
      <NameField value={f.name} onChange={f.setName} onEnter={() => void f.submit()} />
      <ScopeGroups model={model} scopes={f.scopes} toggle={f.toggle} />
      <div className="st-mint-foot">
        <ScopeSummary model={model} scopes={f.scopes} />
        <CreateButton model={model} can={f.can} submit={() => void f.submit()} large />
      </div>
    </div>
  );
}

/* ═════════ list ═════════ */

const DAY = 86400000;
function ago(model: TokensModel, iso: string | null): string {
  if (!iso) return "Never used";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / DAY);
  if (days <= 0) return "Used today";
  if (days === 1) return "Used yesterday";
  if (days < 30) return `Used ${days} days ago`;
  return `Used ${model.formatDate(iso)}`;
}

/** The three non-list outcomes — an error outranks a stale list and is never "no tokens". */
function ListStates({ model, tone }: { model: TokensModel; tone: string }) {
  if (model.loadError) {
    return (
      <div className={cn("st-list-state", "st-list-state--error", tone)}>
        <p role="status" aria-live="polite">
          {model.loadError}
        </p>
        <button type="button" className="st-btn st-btn--tonal" onClick={() => void model.refresh()}>
          Try again
        </button>
      </div>
    );
  }
  if (model.tokens === null) {
    return (
      <div className={cn("st-list-state", tone)} aria-busy="true">
        <p>Loading your tokens…</p>
        <span className="st-skel" aria-hidden="true" />
        <span className="st-skel" aria-hidden="true" />
      </div>
    );
  }
  return (
    <div className={cn("st-list-state st-list-state--empty", tone)}>
      <span className="st-empty-mark" aria-hidden="true">
        <ExpressiveShape shape="flower" className="st-mark-shape" />
        <KeyRoundIcon className="st-mark-icon" />
      </span>
      <p>No tokens yet.</p>
      <p className="st-list-hint">Create one above — it shows up here the moment it exists.</p>
    </div>
  );
}

const isNarrowScope = (model: TokensModel, id: string) => model.scopeOptions.find((s) => s.id === id)?.narrow === true;

function ScopeChips({ model, token, max }: { model: TokensModel; token: TokenRecord; max?: number }) {
  const shown = max ? token.scopes.slice(0, max) : token.scopes;
  const rest = token.scopes.length - shown.length;
  if (token.scopes.length === 0) return <span className="st-chip">no scopes</span>;
  return (
    <span className="st-scopes-line">
      {shown.map((s) => (
        <span
          key={s}
          className="st-chip st-chip--scope-id"
          data-narrow={isNarrowScope(model, s) ? "" : undefined}
          title={model.scopeOptions.find((o) => o.id === s)?.hint}
        >
          {isNarrowScope(model, s) ? <ShieldCheckIcon aria-hidden="true" /> : null}
          {model.scopeLabel(s)}
        </span>
      ))}
      {rest > 0 ? <span className="st-chip">{`+${rest}`}</span> : null}
    </span>
  );
}

function StatePill({ state }: { state: "live" | "revoked" | "expired" }) {
  return (
    <span className="st-state" data-state={state}>
      <span className="st-state-dot" aria-hidden="true" />
      {state === "live" ? "Live" : state === "revoked" ? "Revoked" : "Expired"}
    </span>
  );
}

function RevokeButton({ model, token, compact }: { model: TokensModel; token: TokenRecord; compact?: boolean }) {
  if (token.revokedAt !== null) return null;
  return (
    <button
      type="button"
      className={cn("st-btn st-btn--ghost-error", compact && "st-btn--icon")}
      aria-label={`Revoke ${token.name}`}
      onClick={() => void model.revoke(token)}
    >
      <Trash2Icon aria-hidden="true" />
      {compact ? null : <span>Revoke</span>}
    </button>
  );
}

function Dates({ model, token }: { model: TokensModel; token: TokenRecord }) {
  return (
    <span className="st-dates">
      <span>{`Created ${model.formatDate(token.createdAt)}`}</span>
      <span>{ago(model, token.lastUsedAt)}</span>
      {token.expiresAt ? <span>{`Expires ${model.formatDate(token.expiresAt)}`}</span> : null}
    </span>
  );
}

function ListHead({ title, count }: { title: string; count?: number }) {
  return (
    <div className="st-list-head">
      <p className="st-list-title">{title}</p>
      {count !== undefined ? <span className="st-chip">{count}</span> : null}
    </div>
  );
}

/** Live tokens in lanes — by what they can do — and the retired ones muted beneath. */
function LanesList({ model }: { model: TokensModel }) {
  const tokens = model.tokens;
  if (model.loadError || tokens === null || tokens.length === 0) {
    return (
      <div className={cn("st-list st-list--lanes", ST_FONT)} data-st-hue="tonal">
        <ListHead title="Your tokens" />
        <ListStates model={model} tone="st-lanes-state" />
      </div>
    );
  }
  const live = tokens.filter((t) => model.stateOf(t) === "live");
  const dead = tokens.filter((t) => model.stateOf(t) !== "live");
  const append = live.filter((t) => t.scopes.length > 0 && t.scopes.every((s) => isNarrowScope(model, s)));
  const full = live.filter((t) => !append.includes(t));
  const lane = (title: string, items: TokenRecord[], hint?: string) =>
    items.length === 0 ? null : (
      <div className="st-lane" key={title}>
        {append.length > 0 && full.length > 0 ? (
          <p className="st-lane-title">
            {title}
            {hint ? <span>{hint}</span> : null}
          </p>
        ) : null}
        <ul className="st-cards">
          {items.map((t) => (
            <li key={t.id} className="st-card" data-state="live">
              <span className="st-card-mark" aria-hidden="true">
                <ExpressiveShape shape="cookie12" className="st-mark-shape" />
                <KeyRoundIcon className="st-mark-icon" />
              </span>
              <div className="st-card-main">
                <div className="st-card-top">
                  <span className="st-card-name">{t.name}</span>
                  <StatePill state="live" />
                </div>
                <code className="st-prefix">{model.display(t)}</code>
                <ScopeChips model={model} token={t} />
                <Dates model={model} token={t} />
              </div>
              <RevokeButton model={model} token={t} />
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <div className={cn("st-list st-list--lanes", ST_FONT)} data-st-hue="tonal">
      <ListHead title="Your tokens" count={live.length} />
      {live.length === 0 ? <p className="st-list-hint">Nothing live right now.</p> : null}
      {lane("Read and write", full)}
      {lane("Append-only", append, "can only add signals — safe for CI")}
      {dead.length > 0 ? (
        <details className="st-retired" open>
          <summary>
            <span>Retired</span>
            <span className="st-chip">{dead.length}</span>
          </summary>
          <ul className="st-cards st-cards--dead">
            {dead.map((t) => {
              const state = model.stateOf(t);
              return (
                <li key={t.id} className="st-card" data-state={state}>
                  <span className="st-card-mark" aria-hidden="true">
                    {state === "expired" ? <ClockIcon className="st-mark-icon" /> : <XIcon className="st-mark-icon" />}
                  </span>
                  <div className="st-card-main">
                    <div className="st-card-top">
                      <span className="st-card-name">{t.name}</span>
                      <StatePill state={state} />
                    </div>
                    <code className="st-prefix">{model.display(t)}</code>
                    <ScopeChips model={model} token={t} />
                    <Dates model={model} token={t} />
                  </div>
                  <RevokeButton model={model} token={t} />
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function TokenManager() {
  const model = useTokensModel();

  // Hidden entirely when auth is unconfigured — the local-first default.
  if (model.auth === "loading" || model.auth === "unconfigured") return null;

  if (model.auth !== "signed-in") {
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
      {model.freshSecret ? <BurstSecret model={model} secret={model.freshSecret} /> : null}
      <ComposeMint model={model} />
      <LanesList model={model} />
    </div>
  );
}
