import type { Metadata } from "next";
import { Suspense } from "react";

import { AccountSettings } from "@/components/settings/AccountSettings";

/** /settings — the reader's own settings: account, appearance, agent tokens. */
export const metadata: Metadata = {
  title: "Your settings · arkaik",
  description: "Your account, how projects are drawn in this browser, and the agent tokens that act as you.",
};

export default function AccountSettingsPage() {
  return (
    <Suspense>
      <AccountSettings />
    </Suspense>
  );
}
