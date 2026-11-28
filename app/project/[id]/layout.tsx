"use client";

import { useCallback, useMemo, useState } from "react";
import { isBuiltInMapId } from "@arkaik/schema";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTheme } from "next-themes";
import { CommandPalette } from "@/components/layout/CommandPalette";
import { PageCommandsProvider, type PageNodeHandler } from "@/lib/hooks/usePageCommands";
import { KeyboardShortcutsDialog } from "@/components/layout/KeyboardShortcutsDialog";
import { PageError } from "@/components/layout/PageError";
import { ProjectSidebar } from "@/components/layout/ProjectSidebar";
import { PROJECT_VIEW_SEGMENTS, type ProjectView } from "@/components/layout/ProjectSwitcher";
import { PublishDialog } from "@/components/publik/PublishDialog";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import {
  NODE_PANEL_PARAM,
  ProjectPanelsProvider,
  useProjectPanels,
} from "@/lib/hooks/useProjectPanels";
import { useNodes } from "@/lib/hooks/useNodes";
import { useEffectiveProduct } from "@/lib/hooks/useProductScope";
import { useProject } from "@/lib/hooks/useProject";
import { ProjectAccessProvider, useCanEdit } from "@/lib/hooks/useProjectAccess";
import { useProjectId } from "@/lib/hooks/useProjectId";
import { useProjectExport } from "@/lib/hooks/useProjectExport";
import {
  buildNodeCommands,
  buildProjectCommands,
  summarizePaletteNodes,
  type CommandActionId,
  type PaletteCommand,
} from "@/lib/utils/command-palette";
import { nodeInScope } from "@/lib/utils/product-scope";
import { GUARDED_HOTKEY, useShortcut } from "@/lib/hooks/useShortcut";
import { isEditableElement } from "@/lib/utils/keyboard";

/**
 * What ⌘K offers a reader of a shared project: everything that goes somewhere,
 * nothing that changes the project — no page create action, no Publish.
 */
function commandsFor(commands: PaletteCommand[], canEdit: boolean): PaletteCommand[] {
  if (canEdit) return commands;
  return commands.filter(
    (command) => command.group !== "create" && !(command.target.kind === "action" && command.target.action === "publish"),
  );
}

// The panel stack lives here, not in a page: a page segment remounts whenever
// its dynamic params change, which would reset the stack on every click.
export default function ProjectLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const id = useProjectId();
  return (
    <ProjectAccessProvider projectId={id}>
      <ProjectPanelsProvider>
        <ProjectChrome>{children}</ProjectChrome>
      </ProjectPanelsProvider>
    </ProjectAccessProvider>
  );
}

/**
 * Everything below the provider. Split out precisely so it can call
 * `useProjectPanels` — a hook read in the same component that renders its
 * provider sees no context at all, and the raw bundle item in the switcher
 * needs `openRaw` from up here.
 */
function ProjectChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const id = useProjectId();
  const { project, error: projectError, reload: reloadProject } = useProject(id);
  // The same cached bundle `useProject` reads — no second fetch. The palette
  // lists the flows and views of the scope the sidebar shows.
  const { nodes } = useNodes(id);
  const scope = useEffectiveProduct(id, project);
  const { openRaw, openNode } = useProjectPanels();
  const { exportBundle } = useProjectExport(id);
  // A reader of a shared project gets no way to change it from the chrome:
  // no Publish (a snapshot is the owner's to hand out), no page create action
  // in ⌘K. Export stays — it only reads.
  const canEdit = useCanEdit();
  const { theme, setTheme } = useTheme();
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Owned here rather than in the sidebar: the palette reaches Publish too, and
  // one dialog with two triggers beats two dialogs.
  const [publishOpen, setPublishOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  // One segment per project page, tried in order; `maps` is the fallback
  // because its routes nest (`/maps/journey`) and the project root lands there.
  const currentView: ProjectView =
    PROJECT_VIEW_SEGMENTS.find((segment) => pathname.startsWith(`/project/${id}/${segment}`)) ?? "maps";
  const currentSpecies = currentView === "library" ? searchParams.get("species") : null;
  // The species filter travels across projects; an open panel does not — its
  // node id means nothing in the project you are switching to.
  const currentQueryString = useMemo(() => {
    if (currentView !== "library") return "";
    const params = new URLSearchParams(searchParams.toString());
    params.delete(NODE_PANEL_PARAM);
    return params.toString();
  }, [currentView, searchParams]);

  // Which Quality page is open. `null` on `/quality` itself, which is a
  // redirect to the matrix and never renders a page of its own — the Matrix
  // item stays lit through that frame rather than blinking off and back on.
  const qualityPrefix = `/project/${id}/quality/`;
  const currentQualityView =
    currentView === "quality" && pathname.startsWith(`${qualityPrefix}findings`) ? "findings" : null;

  const mapsPrefix = `/project/${id}/maps/`;
  const currentMapId =
    currentView === "maps" && pathname.startsWith(mapsPrefix)
      ? decodeURIComponent(pathname.slice(mapsPrefix.length).split("/")[0] ?? "") || null
      : null;

  const customMaps = useMemo(() => {
    const stored = project?.project.metadata?.maps;
    if (!Array.isArray(stored)) return [];
    return stored
      // A stored map with a reserved id is shadowed by the built-in (listMaps
      // skips it too): listing it would add a second sidebar entry and a
      // duplicate ⌘K row, both leading to the built-in.
      .filter(
        (definition) =>
          typeof definition?.id === "string" &&
          typeof definition?.title === "string" &&
          !isBuiltInMapId(definition.id),
      )
      .map((definition) => ({ id: definition.id, title: definition.title }));
  }, [project]);

  const commands = useMemo(
    () => buildProjectCommands({ projectId: id, customMaps }),
    [id, customMaps],
  );

  // Search-only rows: they appear once something is typed, never on open.
  // Stored membership is the whole answer for flows and views, so no graph.
  const nodeCommands = useMemo(
    () =>
      buildNodeCommands(
        summarizePaletteNodes(
          nodes.filter(
            (node) => (node.species === "flow" || node.species === "view") && nodeInScope(node, scope),
          ),
        ),
      ),
    [nodes, scope],
  );

  // A flow or view chosen in the palette. The page's own handler first (the
  // Screens map flies to it). Then the panel, in place, wherever something on
  // the page registered that it can show one (`usePageNodePanelHost`). A page
  // state with no host — Overview, Settings, a loading or error screen, a "no
  // map named X" card — hands off to the Library, which opens the panel from
  // `?node=` on arrival; writing `?node=` here would show nothing.
  const goToNode = useCallback(
    (nodeId: string, pageHandler: PageNodeHandler | null, panelHost: boolean) => {
      if (pageHandler) {
        pageHandler(nodeId);
        return;
      }
      if (panelHost) {
        openNode({ nodeId });
        return;
      }
      router.push(`/project/${id}/library?${NODE_PANEL_PARAM}=${encodeURIComponent(nodeId)}`);
    },
    [id, openNode, router],
  );

  // ⌘K and ⌘? live in fields too (TanStack's default for a Mod chord): a chord
  // never competes with typing, and a palette or help you must click out of a
  // field to reach is one nobody uses. Both are properties of the app, not of
  // the page you happen to be on, so they register here.
  useShortcut("command-palette", () => setPaletteOpen((open) => !open));
  useShortcut("shortcuts", () => setShortcutsOpen((open) => !open));

  // Registered here rather than on the Journey map, now that the button that
  // starts an export is in the switcher: a shortcut that only fired on one of
  // seven pages would contradict the menu item sitting on all of them. Still
  // inert inside a field — ⌘E is a text-editing chord on macOS, and the raw
  // bundle editor is a textarea — which is why it is guarded: declining must
  // leave the key to the field.
  useShortcut(
    "export",
    (event) => {
      if (event.defaultPrevented || isEditableElement(event.target)) return;
      event.preventDefault();
      void exportBundle();
    },
    GUARDED_HOTKEY,
  );

  const handleCommandAction = useCallback(
    (action: CommandActionId) => {
      if (action === "publish") {
        if (canEdit) setPublishOpen(true);
        return;
      }
      if (action === "show-shortcuts") {
        setShortcutsOpen(true);
        return;
      }
      setTheme(theme === "dark" ? "light" : "dark");
    },
    [canEdit, setTheme, theme],
  );

  return (
    // Outermost so both the pages (which register their create action) and the
    // palette (which offers it) sit under it.
    <PageCommandsProvider>
      {(pageCommands, nodeHandler, nodePanelHost) => (
        <SidebarProvider defaultOpen>
          {/* The whole bundle, not just the title: the product selector in the
              sidebar header reads `project.metadata.products`, and two props off the
              same object could disagree. */}
          <ProjectSidebar
            projectId={id}
            project={project}
            projectFailed={projectError !== null}
            currentView={currentView}
            currentSpecies={currentSpecies}
            currentQualityView={currentQualityView}
            currentMapId={currentMapId}
            customMaps={customMaps}
            currentQueryString={currentQueryString}
            onOpenCommandPalette={() => setPaletteOpen(true)}
            onOpenPublish={() => setPublishOpen(true)}
            onOpenRaw={openRaw}
          />
          <SidebarInset className="h-svh overflow-hidden">
            {/*
              A project that could not be read replaces the SURFACE, not the chrome
              (#362).

              Keeping the sidebar is the point: the way out of a failed project is
              the project switcher, and blanking the whole screen takes it away. The
              page underneath goes, though — every surface in here reads the same
              project through its own hooks, so it failed too, and letting it render
              its own error under this one would stack two apologies.

              Unmounting `children` is also what makes one retry enough: the page's
              hooks die with it, so a successful reload here remounts them and they
              load from scratch rather than sitting on stale error state.
            */}
            {projectError ? (
              <PageError
                label="project"
                message={projectError}
                onRetry={() => void reloadProject()}
              />
            ) : (
              children
            )}
          </SidebarInset>

          <CommandPalette
            open={paletteOpen}
            onOpenChange={setPaletteOpen}
            // The page's own actions first: on an empty query the palette lists in
            // declaration order, and "New node" is the reason most people opened it.
            // Node rows last: they are search-only, so the idle list is unchanged,
            // and on a tie the page outranks a node through authored order too.
            commands={commandsFor([...pageCommands, ...commands, ...nodeCommands], canEdit)}
            onAction={handleCommandAction}
            onNode={(nodeId) => goToNode(nodeId, nodeHandler, nodePanelHost)}
          />
          <KeyboardShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} inProject />
          {canEdit && (
            <PublishDialog
              open={publishOpen}
              onOpenChange={setPublishOpen}
              projectId={id}
              projectTitle={project?.project.title ?? "Untitled project"}
            />
          )}
        </SidebarProvider>
      )}
    </PageCommandsProvider>
  );
}
