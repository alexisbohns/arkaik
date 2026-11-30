import type { Metadata } from "next";
import { Suspense } from "react";

import { AccountSettings } from "@/components/settings/AccountSettings";

/**
 * /settings/tokens — kept as a door (the account menu, docs and old links point
 * here): your settings, opened on Agent tokens.
 */
export const metadata: Metadata = {
  title: "Agent tokens · arkaik",
  description: "Create and revoke tokens so the arkaik CLI and coding agents can reach your projects.",
};

export default function TokensSettingsPage() {
  return (
    <Suspense>
      <AccountSettings initialSection="tokens" />
    </Suspense>
  );
}
