"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckIcon,
  ChevronsUpDownIcon,
  Code2Icon,
  CopyIcon,
  DownloadIcon,
  FileTextIcon,
  FolderOpenIcon,
  GithubIcon,
  HistoryIcon,
  KeyRoundIcon,
  LogOutIcon,
  RotateCcwIcon,
  Settings2Icon,
  SettingsIcon,
  Share2Icon,
} from "lucide-react";
import { signIn, signOut } from "next-auth/react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  useSidebar,
} from "@/components/ui/sidebar";
import { isSeedProjectId } from "@/lib/data/seed-project-id";
import { useAuthStatus } from "@/lib/hooks/useAuthStatus";
import { useProjectExport } from "@/lib/hooks/useProjectExport";
import { useProjects } from "@/lib/hooks/useProjects";
import { exportProject, importProjectFromFile } from "@/lib/utils/export";

/**
 * The project-scoped pages, which are also the path segment each one lives at —
 * `buildProjectHref` below appends the value verbatim, so switching project
 * lands on the same page in the new one. Declared once and shared with
 * `ProjectSidebar`: two copies drifted apart the moment Settings was added.
 */
export type ProjectView =
  | "overview"
  | "maps"
  | "library"
  | "delivery"
  | "parity"
  | "design"
  | "changelog"
  | "quality"
  | "history"
  | "acceptances"
  | "decisions"
  | "pyramid"
  | "settings";

/**
 * The same views as path segments, in the order a router should try them —
 * `maps` is absent on purpose: its routes nest (`/maps/journey`) and it is the
 * fallback the project root lands on.
 */
export const PROJECT_VIEW_SEGMENTS = [
  "overview",
  "library",
  "delivery",
  "parity",
  "design",
  "changelog",
  "quality",
  "history",
  "acceptances",
  "decisions",
  "pyramid",
  "settings",
] as const satisfies readonly ProjectView[];

interface ProjectSwitcherProps {
  currentProjectId: string;
  currentProjectTitle?: string;
  /**
   * The project could not be read. Without this the absent title is
   * indistinguishable from the loading window, and the header sits on
   * "Loading project..." forever — the #362 lie one level up from the surface.
   */
  currentProjectFailed?: boolean;
  currentView: ProjectView;
  currentQueryString?: string;
  /** Absent for a reader of a shared project: Publish is not offered at all. */
  onOpenPublish?: () => void;
  onOpenRaw: () => void;
  /** A reader of a shared project: a quiet marker beside the project's name. */
  readOnly?: boolean;
  sharedBy?: string;
}

export function ProjectSwitcher({
  currentProjectId,
  currentProjectTitle,
  currentProjectFailed = false,
  currentView,
  currentQueryString,
  onOpenPublish,
  onOpenRaw,
  readOnly = false,
  sharedBy,
}: ProjectSwitcherProps) {
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const { projects, loading } = useProjects();
  const authStatus = useAuthStatus();
  const { exportBundle, exporting } = useProjectExport(currentProjectId);
  const settingsHref = `/project/${currentProjectId}/settings`;
  const isSeed = isSeedProjectId(currentProjectId);
  const [importingCopy, setImportingCopy] = useState(false);

  const sortedProjects = useMemo(
    () => [...projects].sort((left, right) => left.project.title.localeCompare(right.project.title)),
    [projects],
  );

  function buildProjectHref(projectId: string) {
    const basePath = `/project/${projectId}/${currentView}`;
    if (currentView !== "library" || !currentQueryString) {
      return basePath;
    }

    return `${basePath}?${currentQueryString}`;
  }

  function handleProjectSelect(projectId: string) {
    router.push(buildProjectHref(projectId));
    if (isMobile) {
      setOpenMobile(false);
    }
  }

  // Same reason as switching project: on mobile the sidebar is a sheet over the
  // content, so the raw panel would open behind it and look like nothing did.
  function handleOpenRaw() {
    onOpenRaw();
    if (isMobile) {
      setOpenMobile(false);
    }
  }

  /**
   * Snapshot the tab's current sandbox state into a real local project — the
   * one guarded import funnel regenerates the reserved id. What you built is
   * what you keep.
   */
  async function importSeedCopy() {
    setImportingCopy(true);
    try {
      const bundle = await exportProject(currentProjectId);
      const file = new File([JSON.stringify(bundle)], "arkaik-self-map.json", { type: "application/json" });
      const project = await importProjectFromFile(file);
      toast.success(`"${project.title}" was copied to your projects.`);
      router.push(`/project/${project.id}`);
      if (isMobile) setOpenMobile(false);
    } catch (err) {
      console.error("[ProjectSwitcher] Failed to import a copy:", err);
      toast.error(err instanceof Error ? err.message : "Could not import a copy.");
    } finally {
      setImportingCopy(false);
    }
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="cursor-pointer data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                <FolderOpenIcon className="size-4" />
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight group-data-[collapsible=icon]:hidden">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-semibold">
                    {currentProjectTitle ?? (currentProjectFailed ? "Unavailable project" : "Loading project...")}
                  </span>
                  {readOnly && (
                    <span
                      data-read-only-marker=""
                      title={sharedBy ? `Shared with you by ${sharedBy}. You can browse and export it, but not change it.` : "Shared with you. You can browse and export it, but not change it."}
                      className="shrink-0 rounded-full border border-sidebar-border px-1.5 py-px text-[10px] font-medium leading-4 text-sidebar-foreground/70"
                    >
                      Read-only
                    </span>
                  )}
                </span>
                <span className="truncate text-xs text-sidebar-foreground/70">Switch project</span>
              </div>
              <ChevronsUpDownIcon className="ml-auto size-4 group-data-[collapsible=icon]:hidden" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-[--radix-dropdown-menu-trigger-width] min-w-64"
            align="start"
            side={isMobile ? "bottom" : "right"}
            sideOffset={6}
          >
            <DropdownMenuLabel className="text-xs text-muted-foreground">Projects</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {loading ? (
              <div className="space-y-1 p-1">
                <SidebarMenuSkeleton showIcon />
                <SidebarMenuSkeleton showIcon />
                <SidebarMenuSkeleton showIcon />
              </div>
            ) : (
              sortedProjects.map((projectBundle) => {
                const isCurrent = projectBundle.project.id === currentProjectId;

                return (
                  <DropdownMenuItem
                    key={projectBundle.project.id}
                    onClick={() => handleProjectSelect(projectBundle.project.id)}
                    className="cursor-pointer gap-2 p-2"
                  >
                    <div className="flex size-7 items-center justify-center rounded-full bg-(--md-surface-container-high)">
                      <FolderOpenIcon className="size-3.5" />
                    </div>
                    <div className="grid flex-1 text-left leading-tight">
                      <span className="truncate">{projectBundle.project.title}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {projectBundle.nodeCount} node{projectBundle.nodeCount === 1 ? "" : "s"}
                      </span>
                    </div>
                    {isCurrent ? <CheckIcon className="size-4 text-muted-foreground" /> : null}
                  </DropdownMenuItem>
                );
              })
            )}
            <DropdownMenuSeparator />
            {isSeed && (
              <>
                {/* Reset is a plain reload: the seed provider's state is per
                    page load, so a refresh IS the pristine reset. */}
                <DropdownMenuItem className="cursor-pointer gap-2" onClick={() => window.location.reload()}>
                  <RotateCcwIcon className="size-4" />
                  <span>Reset sandbox</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="cursor-pointer gap-2"
                  disabled={importingCopy}
                  onClick={() => void importSeedCopy()}
                >
                  <CopyIcon className="size-4" />
                  <span>{importingCopy ? "Importing…" : "Import a copy"}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            {onOpenPublish && (
              <DropdownMenuItem className="cursor-pointer gap-2" onClick={onOpenPublish}>
                <Share2Icon className="size-4" />
                <span>Publish</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              className="cursor-pointer gap-2"
              onClick={() => void exportBundle()}
              disabled={exporting}
            >
              <DownloadIcon className="size-4" />
              <span>{exporting ? "Exporting..." : "Export JSON"}</span>
            </DropdownMenuItem>
            <DropdownMenuItem className="cursor-pointer gap-2" onClick={handleOpenRaw}>
              <Code2Icon className="size-4" />
              <span>Raw bundle</span>
            </DropdownMenuItem>
            <DropdownMenuItem asChild className="cursor-pointer gap-2">
              <Link href={settingsHref}>
                <Settings2Icon className="size-4" />
                <span>Settings</span>
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild className="cursor-pointer gap-2">
              <Link href={`/project/${currentProjectId}/history`}>
                <HistoryIcon className="size-4" />
                <span>History</span>
              </Link>
            </DropdownMenuItem>

            <DropdownMenuSeparator />
            <DropdownMenuItem asChild className="cursor-pointer gap-2">
              <a href="/docs" target="_blank" rel="noreferrer">
                <FileTextIcon className="size-4" />
                <span>Documentation</span>
              </a>
            </DropdownMenuItem>
            {authStatus.state === "signed-out" && (
              <DropdownMenuItem
                className="cursor-pointer gap-2"
                onClick={() => void signIn("github")}
              >
                <GithubIcon className="size-4" />
                <span>Sign in with GitHub</span>
              </DropdownMenuItem>
            )}
            {authStatus.state === "signed-in" && (
              <>
                <DropdownMenuLabel className="text-xs text-muted-foreground">
                  {authStatus.user.name ?? authStatus.user.email ?? "Account"}
                </DropdownMenuLabel>
                {/* Account-level, like sign-out — a token reaches every project
                    of the account, not the one currently open. */}
                <DropdownMenuItem asChild className="cursor-pointer gap-2">
                  <Link href="/settings">
                    <SettingsIcon className="size-4" />
                    <span>Your settings</span>
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild className="cursor-pointer gap-2">
                  <Link href="/settings/tokens">
                    <KeyRoundIcon className="size-4" />
                    <span>Agent tokens</span>
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="cursor-pointer gap-2"
                  onClick={() => void signOut()}
                >
                  <LogOutIcon className="size-4" />
                  <span>Sign out</span>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}