"use client";

import { LogOutIcon } from "lucide-react";
import { signOut } from "next-auth/react";

import { ExpressiveShape } from "@/components/arkademy/ExpressiveShape";
import { ST_FONT } from "@/components/settings/settings-kit";
import { clearPersistedQueries } from "@/lib/data/query-persistence";
import type { AuthStatusUser } from "@/lib/hooks/useAuthStatus";
import { cn } from "@/lib/utils";

const initialOf = (user: AuthStatusUser) => (user.name ?? user.email ?? "?").trim().charAt(0).toUpperCase() || "?";

/** Who is signed in — a cookie avatar with the initial, name and email — and the way out. */
export function AccountIdentity({ user }: { user: AuthStatusUser }) {
  // The kept hosted reads belong to this account; the next one to sign in on
  // this browser starts with none of them (#429) — same as the account menu.
  const out = () => void clearPersistedQueries().finally(() => signOut());
  return (
    <div className={cn("st-id st-id--avatar", ST_FONT)} data-st-hue="tonal">
      <span className="st-avatar" aria-hidden="true">
        <ExpressiveShape shape="cookie12" className="st-avatar-shape" />
        <span className="st-avatar-initial">{initialOf(user)}</span>
      </span>
      <div className="st-id-text">
        <p className="st-id-name">{user.name ?? "Signed in"}</p>
        {user.email ? <p className="st-id-mail">{user.email}</p> : null}
      </div>
      <button type="button" className="st-btn st-btn--tonal" onClick={out}>
        <LogOutIcon aria-hidden="true" />
        <span>Sign out</span>
      </button>
    </div>
  );
}
