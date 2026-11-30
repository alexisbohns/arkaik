"use client";

import { KeyRoundIcon, PaletteIcon, UserRoundIcon } from "lucide-react";

import { AuthButton } from "@/components/auth/AuthButton";
import { ThemeToggle } from "@/components/theme-toggle";
import { AccountIdentity } from "@/components/settings/AccountIdentity";
import { DisplayPreferencesPanel } from "@/components/settings/DisplayPreferencesPanel";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import type { SettingsGroup, SettingsModel } from "@/components/settings/settings-model";
import { TokenManager } from "@/components/settings/TokenManager";
import { useSettingsSection } from "@/components/settings/useSettingsSection";
import { useAuthStatus } from "@/lib/hooks/useAuthStatus";

/**
 * The reader's own settings — what belongs to them rather than to a project:
 * who they are signed in as, how every project is drawn in this browser, and
 * the agent tokens that act as them.
 *
 * Works signed out and on a local-first deployment too: Appearance needs
 * neither, and the account entries simply are not there.
 */
export function AccountSettings({ initialSection }: { initialSection?: string }) {
  const status = useAuthStatus();
  const authed = status.state === "signed-in";
  const hasAuth = status.state === "signed-in" || status.state === "signed-out";

  const groups: SettingsGroup[] = [
    {
      id: "account",
      label: "Account",
      icon: UserRoundIcon,
      blurb: "Who you are signed in as.",
      entries: authed
        ? [
            {
              id: "identity",
              label: "Signed in",
              icon: UserRoundIcon,
              gist: "GitHub account",
              description:
                "Arkaik knows you by your GitHub account. Projects you own or that were shared with you follow it to any browser.",
              body: <AccountIdentity user={status.user} />,
            },
          ]
        : [],
    },
    {
      id: "appearance",
      label: "Appearance",
      icon: PaletteIcon,
      blurb: "How every project is drawn in this browser.",
      entries: [
        {
          id: "appearance",
          label: "Panels",
          icon: PaletteIcon,
          gist: "Every project, this browser",
          description: "How records open in every project. These stay in this browser — nobody else sees them, and no export carries them.",
          body: <DisplayPreferencesPanel include="browser" />,
        },
      ],
    },
    {
      id: "tokens",
      label: "Agent tokens",
      icon: KeyRoundIcon,
      blurb: "Let the CLI and coding agents act as you.",
      entries: hasAuth
        ? [
            {
              id: "tokens",
              label: "Agent tokens",
              icon: KeyRoundIcon,
              gist: "CLI + MCP access",
              description:
                "Tokens let the arkaik CLI and MCP server act as you from a terminal or CI. They are shown once, stored hashed, and can be revoked at any time.",
              body: <TokenManager />,
            },
          ]
        : [],
    },
  ].filter((g) => g.entries.length > 0);

  const section = useSettingsSection(
    groups.map((g) => g.id),
    initialSection,
  );

  const model: SettingsModel = {
    scope: "account",
    title: "Your settings",
    subject: authed ? (status.user.name ?? status.user.email ?? "Your account") : "This browser",
    groups,
    activeGroupId: section.activeGroupId,
    selectGroup: section.selectGroup,
    crossLink: { href: "/projects", label: "Projects", hint: "Back to your projects" },
    chrome: {
      back: { href: "/projects", label: "Projects" },
      actions: (
        <div className="flex items-center gap-2">
          <AuthButton />
          <ThemeToggle />
        </div>
      ),
    },
  };

  return <SettingsFrame model={model} />;
}
