"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { BoxesIcon, CompassIcon, EyeIcon, GitBranchIcon, PlugIcon, RadioTowerIcon, TriangleAlertIcon, UsersIcon } from "lucide-react";
import { toast } from "sonner";

import { DeleteConfirmDialog } from "@/components/graph/DeleteConfirmDialog";
import { PageError } from "@/components/layout/PageError";
import { PageShell } from "@/components/layout/PageShell";
import { DisplayPreferencesPanel } from "@/components/settings/DisplayPreferencesPanel";
import { FederationPanel } from "@/components/settings/FederationPanel";
import { PositioningPanel } from "@/components/settings/PositioningPanel";
import { ProductManagerPanel } from "@/components/settings/ProductManagerPanel";
import { RepoLinksPanel } from "@/components/settings/RepoLinksPanel";
import { SharePanel } from "@/components/settings/SharePanel";
import { DangerZone } from "@/components/settings/DangerZone";
import { SettingsFrame, UnavailableNotice } from "@/components/settings/SettingsFrame";
import type { SettingsEntry, SettingsGroup, SettingsModel } from "@/components/settings/settings-model";
import { useSettingsSection } from "@/components/settings/useSettingsSection";
import { isHostedProjectId } from "@/lib/data/remote-provider";
import { isSeedProjectId } from "@/lib/data/seed-project-id";
import { useProject } from "@/lib/hooks/useProject";
import { useCanEdit } from "@/lib/hooks/useProjectAccess";
import { useProjectId } from "@/lib/hooks/useProjectId";
import { archiveProject } from "@/lib/utils/export";

/**
 * The project's Settings page — the home for everything that configures a
 * project rather than describes it.
 *
 * It exists because the projects listing was carrying this work: every card had
 * a Repos button and a Delete button next to Open, which made a listing a
 * control panel and put a destructive action one mis-click from the common one.
 * Both moved here, and the card became the link it always should have been.
 *
 * Deletion sits in a Danger zone at the bottom, behind a confirmation, exactly
 * because it is the one action here you cannot undo from the UI.
 */
export default function ProjectSettingsPage() {
  const router = useRouter();
  const id = useProjectId();

  const { project, loading, error: projectError, reload: reloadProject, updateProject } = useProject(id);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const title = project?.project.title ?? "Untitled project";
  /**
   * Repository links are a hosted-only feature: they live in the account
   * database and the webhook resolves against them, so a browser-held project
   * has nowhere to put one. Routing on the id prefix rather than on a fetched
   * flag keeps the answer available on the first render (lib/data/routing-provider.ts).
   */
  const hosted = isHostedProjectId(id);
  /**
   * Whether this is the user's own project. A reader of a shared project sees
   * its settings page but none of what changes the project or who can reach it:
   * the repository links, sharing, the products' editing and the Danger zone are
   * the owner's. The access fails closed (`useCanEdit`), so an owner sees these
   * appear once the server has answered rather than a reader seeing them flash.
   * Local and seed projects are always the owner's.
   */
  const isOwner = useCanEdit();
  const section = useSettingsSection(["access", "integrations", "product", "display", "danger"]);

  async function handleDelete() {
    if (deleting) return;
    setDeleting(true);
    try {
      await archiveProject(id);
      setDeleteOpen(false);
      toast.success(`"${title}" was deleted.`);
      // Back to the listing: staying would leave every other page in this
      // layout reading a project that is no longer there.
      router.push("/projects");
    } catch (err) {
      console.error("[ProjectSettingsPage] Failed to archive project:", err);
      toast.error(err instanceof Error ? err.message : "Could not delete this project.");
      setDeleting(false);
    }
  }

  /**
   * A settings page fed a project that failed to load is a page of wrong
   * answers (#362): the title falls back to "Untitled project" and the products
   * panel shows none, which reads as "you have no products" rather than "we
   * could not read them" — and the reader's fix for that is to declare them
   * again.
   *
   * No loading gate beside it, deliberately: every section here already handles
   * `project === undefined` while the read is in flight (that is what the
   * fallbacks are for), and it is only the FAILURE that is indistinguishable
   * from an answer.
   */
  if (projectError) {
    return (
      <PageError
        label="project settings"
        message={projectError}
        onRetry={() => void reloadProject()}
      />
    );
  }

  const local = (what: string) =>
    `This project lives in this browser, so there is no ${what}. Move it to your account from the projects page and it appears here.`;
  const notice = (entry: Omit<SettingsEntry, "body">, reason: string): SettingsEntry => ({
    ...entry,
    unavailable: { reason },
    body: <UnavailableNotice id={entry.id} reason={reason} />,
  });

  const share: SettingsEntry[] =
    hosted && isOwner
      ? [
          {
            id: "share",
            label: "Share",
            icon: UsersIcon,
            gist: "Who can read it",
            description: `Give someone read-only access to ${title} by their GitHub username. It shows up in their projects the next time they open Arkaik, and you can take it back whenever you like.`,
            body: <SharePanel projectId={id} />,
          },
        ]
      : [];

  const reposHead = {
    id: "repos",
    label: "Linked repositories",
    icon: GitBranchIcon,
    gist: "Merges move acceptances",
    description: `Pull requests merged in these repositories move ${title}’s acceptances. Tell each link which platform it builds, and a merge there marks only that platform shipped.`,
  };
  const repos: SettingsEntry[] = isOwner
    ? [hosted ? { ...reposHead, body: <RepoLinksPanel projectId={id} /> } : notice(reposHead, local("account for a repository link to hang off"))]
    : [];

  const fedHead = {
    id: "federation",
    label: "Federation",
    icon: RadioTowerIcon,
    gist: "Ariko pollen feed",
    description: `Anchoring ${title} to an Ariko plant serves its journal as a pollen feed — the transport the federation reads. The feed itself is hosted-only; the anchor travels with the bundle.`,
  };
  const federation: SettingsEntry = hosted
    ? { ...fedHead, body: <FederationPanel project={project} updateProject={updateProject} /> }
    : notice(fedHead, local("hosted API to serve its feed from"));

  const groups: SettingsGroup[] = [
    { id: "access", label: "Access", icon: UsersIcon, blurb: "Who else can read this project.", entries: share },
    { id: "integrations", label: "Integrations", icon: PlugIcon, blurb: "Repositories and the federation feed.", entries: [...repos, federation] },
    {
      id: "product",
      label: "Product",
      icon: BoxesIcon,
      blurb: "The apps this graph describes and what they stand on.",
      entries: [
        {
          id: "products",
          label: "Products",
          icon: BoxesIcon,
          gist: "Apps sharing one graph",
          description:
            "A project can describe a family of apps sharing one graph. Naming them lets every page scope to one — and lets a web-only dashboard stop dragging down your Android numbers.",
          body: <ProductManagerPanel projectId={id} project={project} updateProject={updateProject} readOnly={!isOwner} />,
        },
        {
          id: "positioning",
          label: "Positioning",
          icon: CompassIcon,
          gist: "Elements of value",
          description: `The elements of value ${title} stands on, how much, and what each level means in your own words. A promise is weighed against these; a draft weighs nothing until you activate it.`,
          body: <PositioningPanel projectId={id} />,
        },
      ],
    },
    {
      id: "display",
      label: "Display",
      icon: EyeIcon,
      blurb: "How this project is drawn for you.",
      entries: [
        {
          id: "display",
          label: "Display preferences",
          icon: EyeIcon,
          gist: "Only what you see",
          description: `How ${title} is drawn for you. These stay in this browser — they are not part of the project, so nobody else sees them and an export never carries them.`,
          body: <DisplayPreferencesPanel projectId={id} include="project" />,
        },
      ],
    },
    {
      id: "danger",
      label: "Danger zone",
      icon: TriangleAlertIcon,
      blurb: "Changes the project itself.",
      tone: "danger",
      // The seed's own archiveProject rejects (the provider is the backstop), but
      // a control that always fails isn't a control.
      entries:
        !isSeedProjectId(id) && isOwner
          ? [
              {
                id: "danger",
                label: "Danger zone",
                icon: TriangleAlertIcon,
                gist: "Delete the project",
                tone: "danger",
                description: "Actions here change the project itself, not what you are looking at.",
                body: (
                  <DangerZone
                    subject={title}
                    deleting={deleting}
                    disabled={loading || deleting}
                    requestDelete={() => setDeleteOpen(true)}
                  />
                ),
              },
            ]
          : [],
    },
  ].filter((g) => g.entries.length > 0) as SettingsGroup[];

  const model: SettingsModel = {
    scope: "project",
    title: "Settings",
    subject: title,
    groups,
    activeGroupId: section.activeGroupId,
    selectGroup: section.selectGroup,
    crossLink: { href: "/settings", label: "Your settings", hint: "Appearance, account and agent tokens — for every project" },
  };

  return (
    <>
      <PageShell title="Settings">
        <SettingsFrame model={model} />
      </PageShell>

      {!isSeedProjectId(id) && isOwner && (
        <DeleteConfirmDialog
          open={deleteOpen}
          onOpenChange={(open) => {
            if (!open && !deleting) setDeleteOpen(false);
          }}
          title="Delete project"
          description={`Archive "${title}" and remove it from your list?`}
          onConfirm={() => void handleDelete()}
        />
      )}
    </>
  );
}
