"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { type Connection, type EdgeMouseHandler, type NodeMouseHandler } from "@xyflow/react";
import { PlusIcon } from "lucide-react";
import {
  buildProductUsageIndex,
  resolveKritikLibrary,
  resolveMapDisplay,
  type MapDefinition,
  type MapDisplayOptions,
} from "@arkaik/schema";
import { toast } from "sonner";
import { SystemCanvas } from "@/components/graph/SystemCanvas";
import type { CanvasFocus } from "@/components/graph/Canvas";
import { MapCanvasControls } from "@/components/maps/MapCanvasControls";
import { MapDisplayPopover } from "@/components/maps/MapDisplayPopover";
import { useReaderDisplay, withReaderDisplay } from "@/components/maps/reader-display";
import { EdgeTypeDialog } from "@/components/graph/EdgeTypeDialog";
import { DeleteConfirmDialog } from "@/components/graph/DeleteConfirmDialog";
import { PageError } from "@/components/layout/PageError";
import { PageLoading } from "@/components/layout/PageLoading";
import { PageShell } from "@/components/layout/PageShell";
import { NewNodeForm, type NewNodeFormData } from "@/components/panels/NewNodeForm";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { EdgeTypeId } from "@/lib/config/edge-types";
import type { Node as DataNode, Edge as DataEdge } from "@/lib/data/types";
import { useEdges } from "@/lib/hooks/useEdges";
import { useAcceptanceIntake } from "@/lib/hooks/useAcceptanceIntake";
import { useNodeRelations } from "@/lib/hooks/useNodeRelations";
import { useProjectPanels } from "@/lib/hooks/useProjectPanels";
import { useNodes } from "@/lib/hooks/useNodes";
import { useProject } from "@/lib/hooks/useProject";
import { useCanEdit } from "@/lib/hooks/useProjectAccess";
import { useEffectiveProduct, useProductList } from "@/lib/hooks/useProductScope";
import { generateNodeId, edgeId } from "@/lib/utils/id";
import { mapProductId, type ProductGraph } from "@/lib/utils/product-scope";
import { buildNodeFindingIndex } from "@/lib/utils/quality";
import type { SystemLayoutMode } from "@/lib/utils/system-layout-options";

interface SystemMapProps {
  projectId: string;
  definition: MapDefinition;
}

/**
 * The System map: the model-centered reading — views, API endpoints, and data
 * models joined by cross-layer edges (docs/spec/maps.md § Built-in Maps).
 * Two renditions: organic (default — cluster/structure reading) and tiered
 * (species tiers — didactic reading), plus a hover/pin neighborhood spotlight
 * for tracing one node's relations inside the dense whole-product picture.
 * Connect-to-create and edge deletion work exactly as on the Journey map;
 * there is no expansion state.
 */
export function SystemMap({ projectId, definition }: SystemMapProps) {
  const { openNode, addressedNodeId } = useProjectPanels();
  // Session-local rendition choice, seeded from the definition's layout hint
  // (organic is the system kind's default — docs/spec/maps.md).
  const [layoutMode, setLayoutMode] = useState<SystemLayoutMode>(() =>
    definition.layout?.algorithm === "layered" ? "tiered" : "organic",
  );
  const [newNodeOpen, setNewNodeOpen] = useState(false);
  const [pendingConnection, setPendingConnection] = useState<Connection | null>(null);
  const [edgeDialogOpen, setEdgeDialogOpen] = useState(false);
  const [deleteEdgeTarget, setDeleteEdgeTarget] = useState<DataEdge | null>(null);
  const [deleteEdgeDialogOpen, setDeleteEdgeDialogOpen] = useState(false);
  // A reader browses: no create or connect, and display changes stay in this
  // tab — JourneyMap's twin.
  const canEdit = useCanEdit();

  const { nodes: dataNodes, loading: nodesLoading, error: nodesError, reload: reloadNodes, updateNode, addNode, applyMutations } = useNodes(projectId);

  const { edges: dataEdges, loading: edgesLoading, error: edgesError, reload: reloadEdges, addEdge, removeEdge, syncEdges } = useEdges(projectId);
  const intake = useAcceptanceIntake({
    projectId: projectId,
    nodes: dataNodes,
    edges: dataEdges,
    applyMutations,
    syncEdges,
  });
  const relations = useNodeRelations({
    projectId: projectId,
    nodes: dataNodes,
    edges: dataEdges,
    applyMutations,
    syncEdges,
  });
  const { project: projectBundle, error: projectError, reload: reloadProject, updateProject } = useProject(projectId);
  const [readerDisplay, setReaderDisplay] = useReaderDisplay(projectId, definition.id);
  // The shell's scope (§ Decision 2), passed down to the canvas cards and to
  // every panel this map opens — never read from a global by the cards
  // themselves. It is also the map's *default* product: `mapProductId` lets
  // the definition's own `product` override it (docs/spec/maps.md § Product Scope).
  //
  // Orthogonal to `display` below: the scope decides which nodes this map may
  // draw and how many platforms any card may claim; the display decides how a
  // card draws whatever it was given.
  const scope = useEffectiveProduct(projectId, projectBundle);
  const productList = useProductList(scope);

  const nodesById = useMemo(() => new Map(dataNodes.map((node) => [node.id, node])), [dataNodes]);

  // Built once per snapshot — `buildProductUsageIndex` is a graph traversal and
  // must never run per node. The canvas renders nothing until `edgesLoading` is
  // false (the early return below), so no reader ever sees the empty-edge
  // answer that would misplace every data model and endpoint for one frame.
  const usageIndex = useMemo(() => buildProductUsageIndex(dataNodes, dataEdges), [dataEdges, dataNodes]);
  const productGraph = useMemo<ProductGraph>(
    () => ({ edges: dataEdges, nodesById, usageIndex }),
    [dataEdges, nodesById, usageIndex],
  );

  const display = useMemo(
    () => resolveMapDisplay(definition, withReaderDisplay(projectBundle?.project, definition.id, readerDisplay)),
    [definition, projectBundle?.project, readerDisplay],
  );

  // On `quality` alone, not on the bundle — JourneyMap's twin, and for its
  // reason: this feeds `SystemCanvas`'s graph build, so a fresh map here would rebuild the
  // graph and re-run ELK over 137 cards every time an unrelated corner of the
  // project changed.
  const nodeFindings = useMemo(
    () => buildNodeFindingIndex(projectBundle?.quality, resolveKritikLibrary(projectBundle?.quality)),
    [projectBundle?.quality],
  );

  const systemHandlers = useMemo(
    () => ({ onOpenDetails: (node: DataNode) => openNode({ nodeId: node.id }) }),
    [openNode],
  );
  const systemScope = useMemo(() => ({ scope, graph: productGraph }), [productGraph, scope]);

  // The per-map override record — see JourneyMap's twin (docs/spec/maps.md
  // § Display Options).
  const handleDisplayChange = useCallback(
    async (patch: MapDisplayOptions) => {
      if (!canEdit) {
        setReaderDisplay(patch);
        return;
      }
      if (!projectBundle) return;

      const metadata = projectBundle.project.metadata ?? {};
      const currentOverrides = metadata.map_display ?? {};

      try {
        await updateProject({
          metadata: {
            ...metadata,
            map_display: {
              ...currentOverrides,
              [definition.id]: { ...currentOverrides[definition.id], ...patch },
            },
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown settings save error";
        toast.error(`Unable to save display preference: ${message}`);
      }
    },
    [canEdit, definition.id, projectBundle, setReaderDisplay, updateProject],
  );

  // Re-frame the viewport when a layout the user asked for lands: armed at
  // mount (ReactFlow's one-time fitView fires while nodes still sit at the
  // origin) and re-armed on each rendition switch. Data-edit relayouts leave
  // the ref unarmed so they never yank the viewport while someone works.
  // A callback from SystemCanvas rather than an effect: it fires exactly once
  // per landed layout, so the requestAnimationFrame dedupe is no longer needed.
  const pendingFitRef = useRef(true);
  const [fitSignal, setFitSignal] = useState(0);

  // The canvas only reports landed layouts (never the placeholder pass), so
  // the ref is the whole condition.
  const handleLayoutVersion = useCallback(() => {
    if (!pendingFitRef.current) return;
    pendingFitRef.current = false;
    setFitSignal((value) => value + 1);
  }, []);

  // The card a click selected, centred in whatever canvas the panel leaves —
  // the camera follows the click, never the panel.
  const [focus, setFocus] = useState<CanvasFocus | null>(null);

  const handleLayoutModeChange = useCallback((value: string) => {
    pendingFitRef.current = true;
    setLayoutMode(value === "tiered" ? "tiered" : "organic");
  }, []);

  const handleNodeClick = useCallback<NodeMouseHandler>(
    (_event, xyNode) => {
      const dataNode = nodesById.get(xyNode.id);
      if (!dataNode) return;
      openNode({ nodeId: dataNode.id });
      setFocus((prev) => ({ nodeId: xyNode.id, version: (prev?.version ?? 0) + 1 }));
    },
    [nodesById, openNode],
  );

  const handleConnect = useCallback((connection: Connection) => {
    if (!connection.source || !connection.target) return;
    setPendingConnection(connection);
    setEdgeDialogOpen(true);
  }, []);

  // The dialog offers only the relationships this ordered pair admits (#317).
  const pendingSpecies = useMemo(
    () => ({
      source: pendingConnection?.source ? nodesById.get(pendingConnection.source)?.species ?? null : null,
      target: pendingConnection?.target ? nodesById.get(pendingConnection.target)?.species ?? null : null,
    }),
    [nodesById, pendingConnection],
  );

  const handleEdgeTypeSelect = useCallback(
    async (edgeType: EdgeTypeId) => {
      if (!pendingConnection?.source || !pendingConnection?.target) return;
      await addEdge({
        id: edgeId(pendingConnection.source, pendingConnection.target),
        project_id: projectId,
        source_id: pendingConnection.source,
        target_id: pendingConnection.target,
        edge_type: edgeType,
      });
      setEdgeDialogOpen(false);
      setPendingConnection(null);
    },
    [addEdge, pendingConnection, projectId],
  );

  const handleEdgeClick = useCallback<EdgeMouseHandler>(
    (_event, xyEdge) => {
      const edge = dataEdges.find((candidate) => candidate.id === xyEdge.id);
      if (!edge) return;
      setDeleteEdgeTarget(edge);
      setDeleteEdgeDialogOpen(true);
    },
    [dataEdges],
  );

  const handleDeleteEdgeConfirm = useCallback(async () => {
    if (!deleteEdgeTarget) return;
    await removeEdge(deleteEdgeTarget.id);
    setDeleteEdgeDialogOpen(false);
    setDeleteEdgeTarget(null);
  }, [deleteEdgeTarget, removeEdge]);

  const handleNodeUpdate = useCallback(
    async (nodeId: string, patch: Partial<Omit<DataNode, "id" | "project_id">>) => {
      await updateNode(nodeId, patch);
    },
    [updateNode],
  );

  const handleCreateNodeFromPanel = useCallback(
    async (species: "flow" | "view", title: string) =>
      addNode({
        id: generateNodeId(species, title, nodesById.keys()),
        project_id: projectId,
        title,
        species,
        status: "idea",
        platforms: [],
      }),
    [addNode, nodesById, projectId],
  );

  const handleCreateNode = useCallback(
    async (data: NewNodeFormData) => {
      await addNode({
        id: generateNodeId(data.species, data.title, nodesById.keys()),
        project_id: projectId,
        title: data.title,
        species: data.species,
        status: data.status,
        platforms: data.platforms,
        metadata: data.metadata,
      });
      setNewNodeOpen(false);
    },
    [addNode, nodesById, projectId],
  );

  if (nodesLoading || edgesLoading) {
    return <PageLoading label="graph" />;
  }

  // A canvas has no empty state to get wrong — which is exactly why it needs
  // this (#362). An unread graph draws as a blank canvas with a working New
  // node button: the most convincing "your product is gone" this app can
  // produce, and the one place where the reader's instinct is to start
  // redrawing it.
  const loadError = nodesError ?? edgesError ?? projectError;
  if (loadError) {
    return (
      <PageError
        label="graph"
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
      {/* The title is the map's own name: the sidebar's Maps group already says
          which section this is, so a `Maps ·` prefix would only repeat it. */}
      <PageShell
        title={definition.title}
        action={canEdit ? { label: "New node", icon: PlusIcon, onClick: () => setNewNodeOpen(true) } : undefined}
        surfaceCard
        allNodes={dataNodes}
        allEdges={dataEdges}
        scope={scope}
        history
        onUpdate={handleNodeUpdate}
        onScreenshot={async (op) => {
          await applyMutations([op]);
        }}
        onCreateNode={handleCreateNodeFromPanel}
        intake={intake}
        relations={relations}
      >
        <SystemCanvas
          definition={definition}
          dataNodes={dataNodes}
          dataEdges={dataEdges}
          display={display}
          handlers={systemHandlers}
          productScope={systemScope}
          nodeFindings={nodeFindings}
          layoutMode={layoutMode}
          fitSignal={fitSignal}
          focus={focus}
          minimapColor={display.minimap_color}
          spotlight
          spotlightNodeId={addressedNodeId}
          onNodeClick={handleNodeClick}
          onConnect={canEdit ? handleConnect : undefined}
          onEdgeClick={canEdit ? handleEdgeClick : undefined}
          onLayoutVersion={handleLayoutVersion}
        />
        <MapCanvasControls>
          <Select value={layoutMode} onValueChange={handleLayoutModeChange}>
            <SelectTrigger className="w-[132px]" aria-label="Layout algorithm">
              <SelectValue placeholder="Layout" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="organic">Organic</SelectItem>
              <SelectItem value="tiered">Tiered</SelectItem>
            </SelectContent>
          </Select>
          <MapDisplayPopover
            value={display}
            onChange={(patch) => void handleDisplayChange(patch)}
            mapTitle={definition.title}
            controls={{ viewPlatforms: true, minimapColor: true }}
          />
        </MapCanvasControls>
      </PageShell>
      <NewNodeForm
        open={newNodeOpen}
        onOpenChange={setNewNodeOpen}
        onSubmit={handleCreateNode}
        products={productList}
        defaultProductId={mapProductId(definition, scope.productId)}
      />
      <EdgeTypeDialog
        open={edgeDialogOpen}
        onOpenChange={(open) => {
          setEdgeDialogOpen(open);
          if (!open) setPendingConnection(null);
        }}
        onSelect={handleEdgeTypeSelect}
        sourceSpecies={pendingSpecies.source}
        targetSpecies={pendingSpecies.target}
      />
      <DeleteConfirmDialog
        open={deleteEdgeDialogOpen}
        onOpenChange={(open) => {
          setDeleteEdgeDialogOpen(open);
          if (!open) setDeleteEdgeTarget(null);
        }}
        title="Delete this edge?"
        description="This will permanently remove the connection between these two nodes. This action cannot be undone."
        onConfirm={handleDeleteEdgeConfirm}
      />
    </>
  );
}
