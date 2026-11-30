"use client";

import { LogOutIcon } from "lucide-react";
import { signOut } from "next-auth/react";

import { Button } from "@/components/ui/button";
import { clearPersistedQueries } from "@/lib/data/query-persistence";
import type { AuthStatusUser } from "@/lib/hooks/useAuthStatus";

/** Who is signed in, and the way out (the `account-identity` slot). */
export function AccountIdentity({ user }: { user: AuthStatusUser }) {
  // The kept hosted reads belong to this account; the next one to sign in on
  // this browser starts with none of them (#429) — same as the account menu.
  const out = () => void clearPersistedQueries().finally(() => signOut());
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{user.name ?? "Signed in"}</p>
        {user.email ? <p className="truncate text-sm text-muted-foreground">{user.email}</p> : null}
      </div>
      <Button variant="outline" className="shrink-0" onClick={out}>
        <LogOutIcon />
        <span>Sign out</span>
      </Button>
    </div>
  );
}
