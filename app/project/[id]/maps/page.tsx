"use client";

import { useMemo, useState } from "react";
import { PlusIcon } from "lucide-react";
import { buildProductUsageIndex, isBuiltInMapId, listMaps, MAP_KINDS, type MapDefinition } from "@arkaik/schema";
import { MapCard } from "@/components/maps/MapCard";
import { MapEditorDialog } from "@/components/maps/MapEditorDialog";
import { DeleteConfirmDialog } from "@/components/graph/DeleteConfirmDialog";
import { PageError } from "@/components/layout/PageError";
import { PageLoading } from "@/components/layout/PageLoading";
import { PageShell } from "@/components/layout/PageShell";
import { PageSurface } from "@/components/layout/PageSurface";
import { useEdges } from "@/lib/hooks/useEdges";
import { useNodes } from "@/lib/hooks/useNodes";
import { useEffectiveProduct } from "@/lib/hooks/useProductScope";
import { useProject } from "@/lib/hooks/useProject";
import { useCanEdit } from "@/lib/hooks/useProjectAccess";
import { useProjectId } from "@/lib/hooks/useProjectId";
import { computeMapCounts } from "@/lib/utils/journey-graph";

/**
 * The kinds `MapEditorDialog` can produce: its Kind select offers exactly
 * these. Editing a stored map of any other kind (a `screens` one) would save
 * it back as a journey, so such a map gets Delete and no Edit.
 */
const EDITABLE_KINDS: readonly string[] = ["journey", "system"];
import { type ProductGraph } from "@/lib/utils/product-scope";

/**
 * The maps index: every reading the project offers — the built-ins plus the
 * custom maps stored at `project.metadata.maps` (docs/spec/maps.md).
 */
export default function ProjectMapsPage() {
  const id = useProjectId();

  const [editorOpen, setEditorOpen] = useState(false);
  const [editorTarget, setEditorTarget] = useState<MapDefinition | undefined>(undefined);
  const [deleteTarget, setDeleteTarget] = useState<MapDefinition | null>(null);
  // A reader of a shared project opens maps; making, editing and deleting them is the owner's.
  const canEdit = useCanEdit();

  const { nodes: dataNodes, loading: nodesLoading, error: nodesError, reload: reloadNodes } = useNodes(id);
  const { edges: dataEdges, loading: edgesLoading, error: edgesError, reload: reloadEdges } = useEdges(id);
  const { project: projectBundle, loading: projectLoading, error: projectError, reload: reloadProject, updateProject } = useProject(id);

  // The shell's scope (§ Decision 2) is a map's *default* product; a stored
  // definition's own `product` overrides it (`mapProductId`). The counts on
  // these cards go through `computeMapCounts`, which counts each kind through
  // its own renderer — or a card would advertise a node count the map it links
  // to does not show.
  const scope = useEffectiveProduct(id, projectBundle);

  const nodesById = useMemo(() => new Map(dataNodes.map((node) => [node.id, node])), [dataNodes]);

  // Built once per snapshot — `buildProductUsageIndex` is a graph traversal and
  // must never run per node, let alone per map. The page renders nothing until
  // `edgesLoading` is false, so no reader sees the empty-edge answer.
  const usageIndex = useMemo(() => buildProductUsageIndex(dataNodes, dataEdges), [dataEdges, dataNodes]);
  const productGraph = useMemo<ProductGraph>(
    () => ({ edges: dataEdges, nodesById, usageIndex }),
    [dataEdges, nodesById, usageIndex],
  );

  const maps = useMemo(
    () => (projectBundle ? listMaps(projectBundle.project) : []),
    [projectBundle],
  );

  const storedMaps = useMemo<MapDefinition[]>(() => {
    const stored = projectBundle?.project.metadata?.maps;
    return Array.isArray(stored) ? stored : [];
  }, [projectBundle]);

  const counts = useMemo(
    () =>
      new Map(
        maps.map((definition) => [
          definition.id,
          computeMapCounts(definition, {
            dataNodes,
            dataEdges,
            project: projectBundle?.project,
            scope,
            graph: productGraph,
          }),
        ]),
      ),
    [dataEdges, dataNodes, maps, productGraph, projectBundle?.project, scope],
  );

  async function saveStoredMaps(nextStored: MapDefinition[]) {
    if (!projectBundle) return;
    await updateProject({
      metadata: {
        ...(projectBundle.project.metadata ?? {}),
        maps: nextStored,
      },
    });
  }

  async function handleSaveMap(definition: MapDefinition) {
    const existingIndex = storedMaps.findIndex((stored) => stored.id === definition.id);
    const nextStored = [...storedMaps];
    if (existingIndex >= 0) nextStored[existingIndex] = definition;
    else nextStored.push(definition);
    await saveStoredMaps(nextStored);
  }

  async function handleDeleteMap() {
    if (!deleteTarget) return;
    await saveStoredMaps(storedMaps.filter((stored) => stored.id !== deleteTarget.id));
    setDeleteTarget(null);
  }

  if (nodesLoading || edgesLoading || projectLoading) {
    return <PageLoading label="maps" />;
  }

  // Before the grid, never after (#362). This index has no empty sentence at
  // all, which makes it worse rather than better: a failed project read lists
  // the two built-ins with 0/0 counts and silently drops every custom map, so
  // the reader concludes their saved maps were deleted.
  const loadError = nodesError ?? edgesError ?? projectError;
  if (loadError) {
    return (
      <PageError
        label="maps"
        message={loadError}
        onRetry={() => {
          void reloadNodes();
          void reloadEdges();
          void reloadProject();
        }}
      />
    );
  }

  return (
    <>
      <PageShell
        title="Maps"
        // Node wiring for the panels ⌘K opens here: a flow or view chosen in
        // the palette opens in place, and the panel resolves it against these.
        allNodes={dataNodes}
        allEdges={dataEdges}
        scope={scope}
        action={
          canEdit
            ? {
                label: "New map",
                icon: PlusIcon,
                onClick: () => {
                  setEditorTarget(undefined);
                  setEditorOpen(true);
                },
              }
            : undefined
        }
      >
        <PageSurface contentClassName="grid gap-4 sm:grid-cols-2">
          {maps.map((definition) => {
            const count = counts.get(definition.id) ?? { nodes: 0, edges: 0 };
            // The schema's reserved set, not a list of names here: a third
            // built-in once got Edit and Delete from a hard-coded pair.
            const builtIn = isBuiltInMapId(definition.id);
            const renderable = (MAP_KINDS as readonly string[]).includes(definition.kind);
            const editable = canEdit && !builtIn && EDITABLE_KINDS.includes(definition.kind);

            return (
              <MapCard
                key={definition.id}
                definition={definition}
                href={`/project/${id}/maps/${definition.id}`}
                nodeCount={count.nodes}
                edgeCount={count.edges}
                builtIn={builtIn}
                renderable={renderable}
                onEdit={
                  !editable
                    ? undefined
                    : () => {
                        setEditorTarget(definition);
                        setEditorOpen(true);
                      }
                }
                onDelete={builtIn || !canEdit ? undefined : () => setDeleteTarget(definition)}
              />
            );
          })}
        </PageSurface>
      </PageShell>

      <MapEditorDialog
        open={editorOpen}
        onOpenChange={setEditorOpen}
        initialDefinition={editorTarget}
        existingMapIds={maps.map((definition) => definition.id)}
        allNodes={dataNodes}
        onSave={handleSaveMap}
      />
      <DeleteConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={`Delete map "${deleteTarget?.title ?? ""}"?`}
        description="This removes the saved map definition. The graph itself is untouched."
        confirmLabel="Delete"
        onConfirm={() => void handleDeleteMap()}
      />
    </>
  );
}
