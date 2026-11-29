"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2Icon, SendIcon, UserMinusIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addShare, listShares, removeShare, shareErrorCode, type ProjectShare } from "@/lib/data/shares-client";

/**
 * Sharing a hosted project read-only, by GitHub username
 * (db/migrations/014_project_shares.sql). Owner-only: the settings page renders
 * it for the owner of a hosted project and for nobody else, and the route
 * refuses everyone but the owner on its own.
 *
 * The invitee is named by their GitHub login because that is the identity the
 * sign-in already holds, so there is no invitation to send and nothing to
 * accept: the project is on their list from their next load, and revoking is
 * just as immediate. The server resolves the login to GitHub's numeric id, so
 * `@Alice`, `alice` and `ALICE` are one person and sharing twice is harmless.
 *
 * Same shape as RepoLinksPanel, its nearest sibling: an add row, then the list.
 * The errors are inline under the field rather than toasts, because they are
 * about what was just typed and the field is where the fix goes.
 */

/** What each refusal the share route can give means to the person who typed. */
const ERROR_COPY: Record<string, string> = {
  unknown_github_user: "There is no GitHub user by that name. Check the spelling and try again.",
  cannot_share_with_self: "That is you — this project is already yours.",
  share_limit: "A project can be shared with at most 25 people. Remove someone to make room.",
  github_unavailable: "GitHub could not be reached just now. Try again in a moment.",
  invalid_login: "Enter a GitHub username, like @octocat.",
};

const FALLBACK_ERROR = "Could not share this project. Try again.";

export interface SharePanelProps {
  projectId: string;
}

export function SharePanel({ projectId }: SharePanelProps) {
  const [shares, setShares] = useState<ProjectShare[] | null>(null);
  /** A failed read is not an empty list: "nobody yet" would invite sharing again with someone already in. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [login, setLogin] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoadError(null);
    try {
      setShares(await listShares(projectId));
    } catch (err) {
      console.error("[SharePanel] Failed to load shares:", err);
      setLoadError(err instanceof Error ? err.message : "Unable to load who this project is shared with.");
    }
  }, [projectId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function share() {
    const name = login.trim();
    if (!name || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      await addShare(projectId, name);
      setLogin("");
      await refresh();
    } catch (err) {
      const code = shareErrorCode(err);
      if (!code) console.error("[SharePanel] Failed to share project:", err);
      setFormError((code && ERROR_COPY[code]) || FALLBACK_ERROR);
    } finally {
      setSaving(false);
    }
  }

  async function revoke(entry: ProjectShare) {
    setRemoving(entry.providerAccountId);
    try {
      await removeShare(projectId, entry.providerAccountId);
      await refresh();
    } catch (err) {
      console.error("[SharePanel] Failed to remove share:", err);
      toast.error(`Could not remove ${entry.login}.`);
    } finally {
      setRemoving(null);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div data-field-group="" className="flex gap-2">
          <Input
            placeholder="GitHub username"
            aria-label="GitHub username"
            aria-invalid={formError ? true : undefined}
            aria-describedby={formError ? "share-error" : undefined}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={login}
            onChange={(e) => {
              setLogin(e.target.value);
              if (formError) setFormError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void share();
            }}
            className="flex-1"
          />
          <Button className="cursor-pointer" onClick={() => void share()} disabled={saving || !login.trim()}>
            {saving ? <Loader2Icon className="animate-spin" /> : <SendIcon />}
            <span>Share</span>
          </Button>
        </div>
        {formError ? (
          <p id="share-error" className="text-sm text-destructive" role="alert">
            {formError}
          </p>
        ) : null}
      </div>

      {loadError ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-destructive" role="status" aria-live="polite">
            {loadError}
          </p>
          <Button variant="outline" size="sm" className="cursor-pointer" onClick={() => void refresh()}>
            Try again
          </Button>
        </div>
      ) : shares === null ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : shares.length === 0 ? (
        <p className="text-sm text-muted-foreground">Not shared with anyone yet.</p>
      ) : (
        <ul data-settings-list="" className="flex flex-col divide-y rounded-md border">
          {shares.map((entry) => (
            <li key={entry.providerAccountId} className="flex items-center gap-3 px-3 py-2">
              {/* GitHub serves an avatar for any login at this address, so there
                  is nothing to store; alt is empty because the login beside it
                  already names the person. */}
              {/* eslint-disable-next-line @next/next/no-img-element -- a 24px third-party avatar; next/image would need the host allow-listed for nothing */}
              <img
                src={`https://github.com/${encodeURIComponent(entry.login)}.png?size=40`}
                alt=""
                width={24}
                height={24}
                loading="lazy"
                className="size-6 shrink-0 rounded-full bg-muted"
              />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{entry.login}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {new Date(entry.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="cursor-pointer"
                disabled={removing === entry.providerAccountId}
                onClick={() => void revoke(entry)}
              >
                <UserMinusIcon />
                <span>Remove</span>
                <span className="sr-only"> {entry.login}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}

      <p className="text-xs text-muted-foreground">
        People you share with can browse everything in this project, but can&rsquo;t change anything.
      </p>
    </div>
  );
}
