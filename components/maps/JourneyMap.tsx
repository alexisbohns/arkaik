"use client";

import Link from "next/link";
import { useState, useCallback, useMemo } from "react";
import { type NodeMouseHandler, type Connection, type EdgeMouseHandler } from "@xyflow/react";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import {
  buildProductUsageIndex,
  coverSlotOf,
  productWebFormats,
  resolveKritikLibrary,
  resolveMapDisplay,
  type MapDefinition,
  type MapDisplayOptions,
  type ShotSlot,
} from "@arkaik/schema";
import { JourneyCanvas } from "@/components/graph/JourneyCanvas";
import type { CanvasFocus } from "@/components/graph/Canvas";
import { MapCanvasControls } from "@/components/maps/MapCanvasControls";
import { MapDisplayPopover } from "@/components/maps/MapDisplayPopover";
import { useReaderDisplay, withReaderDisplay } from "@/components/maps/reader-display";
import { EdgeTypeDialog } from "@/components/graph/EdgeTypeDialog";
import { DeleteConfirmDialog } from "@/components/graph/DeleteConfirmDialog";
import { PageError } from "@/components/layout/PageError";
import { PageLoading } from "@/components/layout/PageLoading";
import { PageShell } from "@/components/layout/PageShell";
import { ShotPreviewDialog } from "@/components/panels/ShotPreviewDialog";
import { NewNodeForm, type NewNodeFormData } from "@/components/panels/NewNodeForm";
import { InsertBetweenDialog, type InsertEntryType } from "@/components/panels/InsertBetweenDialog";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useNodes } from "@/lib/hooks/useNodes";
import { useEdges } from "@/lib/hooks/useEdges";
import { useProject } from "@/lib/hooks/useProject";
import { useCanEdit } from "@/lib/hooks/useProjectAccess";
import { useEffectiveProduct, useProductList } from "@/lib/hooks/useProductScope";
import { useAcceptanceIntake } from "@/lib/hooks/useAcceptanceIntake";
import { useNodeRelations } from "@/lib/hooks/useNodeRelations";
import { useProjectPanels } from "@/lib/hooks/useProjectPanels";
import { useKeyboardShortcuts } from "@/lib/hooks/useKeyboardShortcuts";
import { generateNodeId, edgeId } from "@/lib/utils/id";
import { wouldCreateCycle } from "@/lib/utils/cycle";
import { productDisplayTitle, scopedProduct, type ProductGraph } from "@/lib/utils/product-scope";
import type { SpeciesId } from "@/lib/config/species";
import type { Node as DataNode, Edge as DataEdge, PlaylistEntry } from "@/lib/data/types";
import type { EdgeTypeId } from "@/lib/config/edge-types";
import {
  collectReferencedNodeIds,
  createPlaylistEntryForSpecies,
  getBaseNodeId,
  getPlaylistEntries,
} from "@/lib/utils/graph-build";
import {
  computeViewApiRelations,
  resolveJourneySelection,
} from "@/lib/utils/journey-graph";
import { buildNodeFindingIndex } from "@/lib/utils/quality";
import { previewSlots } from "@/lib/utils/screenshot-ops";

interface JourneyMapProps {
  projectId: string;
  /** The map being rendered — a scoped journey overrides the anchor via `root_node_id`. */
  definition?: MapDefinition;
}

/**
 * The Journey map: the navigation-centered compose/playlist drill-down canvas
 * with full editing (vision.md § Core Product). Extracted from the former
 * canvas page; graph construction lives in lib/utils/journey-graph.ts.
 *
 * A journey is product-scoped exactly as the System map is — the anchor **and**
 * a membership filter over the candidate nodes, both resolved once by
 * `resolveJourneySelection` (docs/spec/maps.md § Product Scope). When the
 * anchor does not resolve inside the scoped product, the canvas is replaced by
 * an empty state that names the reason; drawing another product's graph under
 * this one's platform menu is the bug that shape exists to prevent.
 */
export function JourneyMap({ projectId, definition }: JourneyMapProps) {
  const id = projectId;

  const { openNode, topPanelNodeId } = useProjectPanels();
  // A reader of a shared project browses the journey: no create, connect,
  // delete or insert, and display changes stay in this tab (see below).
  const canEdit = useCanEdit();

  // `null` until the first toggle: before that, the first top-level flow is
  // open so a fresh project opens on a real map instead of a bare root.
  // Derived in render, not set in an effect, so the first paint already has it
  // and the first fit frames the expanded map.
  const [touchedFlows, setTouchedFlows] = useState<Set<string> | null>(null);
  const [toggled, setToggled] = useState<{ nodeId: string; version: number } | null>(null);
  const [zoomNode, setZoomNode] = useState<DataNode | null>(null);
  const [zoomSlot, setZoomSlot] = useState<ShotSlot | undefined>(undefined);
  const [newNodeOpen, setNewNodeOpen] = useState(false);
  const [newNodePreset, setNewNodePreset] = useState<{ parentId: string; species: SpeciesId; insertBeforeId?: string } | null>(null);
  const [insertBetweenOpen, setInsertBetweenOpen] = useState(false);
  const [insertBetweenType, setInsertBetweenType] = useState<InsertEntryType>("view");
  const [insertBetweenContext, setInsertBetweenContext] = useState<{
    parentId: string;
    insertBeforeId: string;
  } | null>(null);
  const [playlistError, setPlaylistError] = useState<string | null>(null);

  const { nodes: dataNodes, loading: nodesLoading, error: nodesError, reload: reloadNodes, updateNode, addNode, removeNode, removeNodes, applyMutations } = useNodes(id);

  const { edges: dataEdges, loading: edgesLoading, error: edgesError, reload: reloadEdges, addEdge, removeEdge, syncEdges } = useEdges(id);
  const intake = useAcceptanceIntake({
    projectId: id,
    nodes: dataNodes,
    edges: dataEdges,
    applyMutations,
    syncEdges,
  });
  const relations = useNodeRelations({
    projectId: id,
    nodes: dataNodes,
    edges: dataEdges,
    applyMutations,
    syncEdges,
  });
  const { project: projectBundle, loading: projectLoading, error: projectError, reload: reloadProject, updateProject } = useProject(id);
  // The shell's scope (§ Decision 2), passed down to the canvas cards and to
  // every panel this map opens — never read from a global by the cards
  // themselves. It is also this journey's default product, and so reaches the
  // anchor chain below.
  const scope = useEffectiveProduct(id, projectBundle);
  const productList = useProductList(scope);

  // Built-in maps have no stored definition to carry a `display`, so the id is
  // what the override record is keyed by — the anonymous mount is the Journey.
  const mapId = definition?.id ?? "journey";
  const [readerDisplay, setReaderDisplay] = useReaderDisplay(projectId, mapId);
  const display = useMemo(
    () => resolveMapDisplay({ id: mapId, display: definition?.display }, withReaderDisplay(projectBundle?.project, mapId, readerDisplay)),
    [definition?.display, mapId, projectBundle?.project, readerDisplay],
  );

  const nodesById = useMemo(
    () => new Map(dataNodes.map((node) => [node.id, node])),
    [dataNodes],
  );

  const composeChildIdsByParent = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const edge of dataEdges) {
      if (edge.edge_type !== "composes") continue;
      const children = map.get(edge.source_id) ?? [];
      children.push(edge.target_id);
      map.set(edge.source_id, children);
    }
    return map;
  }, [dataEdges]);

  // Built once per snapshot — `buildProductUsageIndex` is a graph traversal and
  // must never run per node. The canvas renders nothing until `edgesLoading` is
  // false, so no reader sees the empty-edge answer.
  const usageIndex = useMemo(() => buildProductUsageIndex(dataNodes, dataEdges), [dataEdges, dataNodes]);
  const productGraph = useMemo<ProductGraph>(
    () => ({ edges: dataEdges, nodesById, usageIndex }),
    [dataEdges, nodesById, usageIndex],
  );

  // The membership restriction, the anchor chain, and the compose closure — one
  // function, shared with the maps index and the Overview's Maps card so a card
  // cannot advertise a count this canvas does not draw (docs/spec/maps.md
  // § Product Scope).
  const selection = useMemo(
    () =>
      resolveJourneySelection({
        definition,
        dataNodes,
        dataEdges,
        project: projectBundle?.project,
        scope,
        graph: productGraph,
      }),
    [dataEdges, dataNodes, definition, productGraph, projectBundle?.project, scope],
  );

  const { anchorNode: explicitRootNode, composeClosure } = selection;

  const topLevelFlowIds = useMemo(() => {
    if (explicitRootNode) {
      return composeClosure.flowIds;
    }

    return new Set(
      selection.nodes
        .filter((node) => node.species === "flow" && !selection.composeParentByChild.has(node.id))
        .map((node) => node.id),
    );
  }, [composeClosure, explicitRootNode, selection]);

  const allFlowIds = useMemo(
    () => new Set(dataNodes.filter((node) => node.species === "flow").map((node) => node.id)),
    [dataNodes],
  );

  const expandedFlows = useMemo(() => {
    if (touchedFlows === null) {
      const [firstTopLevelFlowId] = topLevelFlowIds;
      return firstTopLevelFlowId ? new Set([firstTopLevelFlowId]) : new Set<string>();
    }
    // A flow that no longer exists cannot stay expanded.
    return new Set([...touchedFlows].filter((flowId) => allFlowIds.has(flowId)));
  }, [allFlowIds, topLevelFlowIds, touchedFlows]);

  const viewApiRelationsByViewId = useMemo(
    () => computeViewApiRelations(dataEdges, nodesById),
    [dataEdges, nodesById],
  );

  // On `quality` alone, not on the bundle: this feeds `JourneyCanvas`'s graph build, and a
  // fresh map here would rebuild the graph — and re-run ELK — every time an
  // unrelated corner of the project changed. Projects with no audit memoize
  // an empty map once and never think about it again.
  const nodeFindings = useMemo(
    () => buildNodeFindingIndex(projectBundle?.quality, resolveKritikLibrary(projectBundle?.quality)),
    [projectBundle?.quality],
  );

  const getPlaylist = useCallback((nodeId: string): string[] => {
    return collectReferencedNodeIds(getPlaylistEntries(nodesById, nodeId));
  }, [nodesById]);

  // The card a click selected, centred in whatever canvas the panel leaves —
  // the camera follows the click, never the panel (a panel opening or closing
  // re-fits nothing).
  const [focus, setFocus] = useState<CanvasFocus | null>(null);

  const [pendingConnection, setPendingConnection] = useState<Connection | null>(null);
  const [edgeDialogOpen, setEdgeDialogOpen] = useState(false);

  const [deleteNodeTarget, setDeleteNodeTarget] = useState<DataNode | null>(null);
  const [deleteNodeDialogOpen, setDeleteNodeDialogOpen] = useState(false);
  const [deleteNodeCascade, setDeleteNodeCascade] = useState(false);

  const getDescendantIds = useCallback(
    (nodeId: string): string[] => {
      const result: string[] = [];
      const visited = new Set<string>();
      const queue = [nodeId];
      while (queue.length > 0) {
        const current = queue.shift()!;
        const composedChildren = composeChildIdsByParent.get(current) ?? [];
        const playlistChildren = getPlaylist(current);
        const children = [...new Set([...composedChildren, ...playlistChildren])]
          .map((childId) => nodesById.get(childId))
          .filter((child): child is DataNode => Boolean(child));
        for (const child of children) {
          if (visited.has(child.id)) continue;
          visited.add(child.id);
          result.push(child.id);
          queue.push(child.id);
        }
      }
      return result;
    },
    [composeChildIdsByParent, getPlaylist, nodesById],
  );

  const handleDeleteNodeRequest = useCallback((nodeId: string) => {
    const node = dataNodes.find((n) => n.id === nodeId);
    if (!node) return;
    setDeleteNodeTarget(node);
    setDeleteNodeCascade(false);
    setDeleteNodeDialogOpen(true);
  }, [dataNodes]);

  const handleDeleteNodeConfirm = useCallback(async () => {
    if (!deleteNodeTarget) return;
    const idsToDelete = deleteNodeCascade
      ? [deleteNodeTarget.id, ...getDescendantIds(deleteNodeTarget.id)]
      : [deleteNodeTarget.id];
    await removeNodes(idsToDelete);
    setDeleteNodeDialogOpen(false);
    setDeleteNodeTarget(null);
    // Panels for the deleted nodes close themselves — the stack resolves its
    // entries against `dataNodes` and drops the ones that no longer resolve.
  }, [deleteNodeTarget, deleteNodeCascade, getDescendantIds, removeNodes]);

  const [deleteEdgeTarget, setDeleteEdgeTarget] = useState<DataEdge | null>(null);
  const [deleteEdgeDialogOpen, setDeleteEdgeDialogOpen] = useState(false);

  const deleteNodeDescendantCount = useMemo(
    () => (deleteNodeTarget ? getDescendantIds(deleteNodeTarget.id).length : 0),
    [deleteNodeTarget, getDescendantIds],
  );

  const handleEdgeClick = useCallback<EdgeMouseHandler>((_event, xyEdge) => {
    if (xyEdge.id.startsWith("compose-")) return;
    const edgeIdPart = xyEdge.id.split("--")[0];
    const edge = dataEdges.find((e) => e.id === edgeIdPart);
    if (!edge) return;
    setDeleteEdgeTarget(edge);
    setDeleteEdgeDialogOpen(true);
  }, [dataEdges]);

  const handleDeleteEdgeConfirm = useCallback(async () => {
    if (!deleteEdgeTarget) return;
    await removeEdge(deleteEdgeTarget.id);
    setDeleteEdgeDialogOpen(false);
    setDeleteEdgeTarget(null);
  }, [deleteEdgeTarget, removeEdge]);

  const toggleFlow = useCallback((flowId: string, visualNodeId: string) => {
    setTouchedFlows((prev) => {
      const next = new Set(prev ?? expandedFlows);
      if (!next.delete(flowId)) next.add(flowId);
      return next;
    });
    setToggled((prev) => ({ nodeId: visualNodeId, version: (prev?.version ?? 0) + 1 }));
  }, [expandedFlows]);

  const handleNodeUpdate = useCallback(
    async (nodeId: string, patch: Partial<Omit<DataNode, "id" | "project_id">>) => {
      await updateNode(nodeId, patch);
    },
    [updateNode],
  );

  const handleCreateNodeFromPanel = useCallback(
    async (species: "flow" | "view", title: string) => {
      const createdNode = await addNode({
        id: generateNodeId(species, title, nodesById.keys()),
        project_id: id,
        title,
        species,
        status: "idea",
        platforms: [],
      });

      return createdNode;
    },
    [addNode, id, nodesById],
  );

  const handleInsertPlaylistEntry = useCallback(
    async (parentId: string, entry: PlaylistEntry, insertBeforeId: string) => {
      const parentNode = nodesById.get(parentId);
      if (!parentNode || parentNode.species !== "flow") return false;

      if (entry.type === "view" || entry.type === "flow") {
        const nodeId = entry.type === "view" ? entry.view_id : entry.flow_id;

        if (entry.type === "flow") {
          if (wouldCreateCycle(parentNode.id, nodeId, dataNodes)) {
            setPlaylistError(`Cannot add Flow ${nodeId}: it would create a circular reference.`);
            return false;
          }
        }

        const hasComposeEdge = dataEdges.some(
          (edge) => edge.edge_type === "composes" && edge.source_id === parentId && edge.target_id === nodeId,
        );

        if (!hasComposeEdge) {
          await addEdge({
            id: edgeId(parentId, nodeId),
            project_id: id,
            source_id: parentId,
            target_id: nodeId,
            edge_type: "composes",
          });
        }
      }

      const existingEntries = Array.isArray(parentNode.metadata?.playlist?.entries)
        ? [...parentNode.metadata.playlist.entries]
        : [];

      const existingPlaylistIds = collectReferencedNodeIds(existingEntries);
      const insertIndex = existingPlaylistIds.indexOf(insertBeforeId);

      if (insertIndex >= 0) {
        existingEntries.splice(insertIndex, 0, entry);
      } else {
        existingEntries.push(entry);
      }

      await updateNode(parentNode.id, {
        metadata: {
          ...parentNode.metadata,
          playlist: {
            entries: existingEntries,
          },
        },
      });
      return true;
    },
    [addEdge, dataEdges, dataNodes, id, nodesById, updateNode],
  );

  const handleAddChildNode = useCallback((parentId: string, childSpecies: SpeciesId) => {
    setNewNodePreset({ parentId, species: childSpecies });
    setNewNodeOpen(true);
  }, []);

  const handleInsertBetween = useCallback((parentFlowVisualId: string, targetEntryVisualId: string) => {
    const parentId = getBaseNodeId(parentFlowVisualId);
    const insertBeforeId = getBaseNodeId(targetEntryVisualId);
    const parentNode = nodesById.get(parentId);
    if (!parentNode || parentNode.species !== "flow") return;
    setInsertBetweenType("view");
    setInsertBetweenContext({ parentId, insertBeforeId });
    setInsertBetweenOpen(true);
  }, [nodesById]);

  const handleInsertBetweenSelect = useCallback(async (nodeId: string) => {
    if (!insertBetweenContext) return;
    if (insertBetweenType !== "view" && insertBetweenType !== "flow") return;
    const entry = createPlaylistEntryForSpecies(insertBetweenType, nodeId);
    if (!entry) return;
    setPlaylistError(null);
    const inserted = await handleInsertPlaylistEntry(
      insertBetweenContext.parentId,
      entry,
      insertBetweenContext.insertBeforeId,
    );
    if (inserted) {
      setInsertBetweenOpen(false);
      setInsertBetweenContext(null);
    }
  }, [handleInsertPlaylistEntry, insertBetweenContext, insertBetweenType]);

  const handleInsertBetweenCreate = useCallback(async (title: string) => {
    if (!insertBetweenContext) return;
    if (insertBetweenType !== "view" && insertBetweenType !== "flow") return;
    setPlaylistError(null);
    const createdNode = await handleCreateNodeFromPanel(insertBetweenType, title);
    const entry = createPlaylistEntryForSpecies(insertBetweenType, createdNode.id);
    if (!entry) return;
    const inserted = await handleInsertPlaylistEntry(
      insertBetweenContext.parentId,
      entry,
      insertBetweenContext.insertBeforeId,
    );
    if (inserted) {
      setInsertBetweenOpen(false);
      setInsertBetweenContext(null);
    }
  }, [handleCreateNodeFromPanel, handleInsertPlaylistEntry, insertBetweenContext, insertBetweenType]);

  const handleInsertBetweenStructured = useCallback(async (label: string) => {
    if (!insertBetweenContext) return;
    if (insertBetweenType !== "condition" && insertBetweenType !== "junction") return;

    const entry: PlaylistEntry = insertBetweenType === "condition"
      ? {
          type: "condition",
          label: label.trim() || "Condition",
          if_true: [],
          if_false: [],
        }
      : {
          type: "junction",
          label: label.trim() || "Junction",
          cases: [{ label: "Case 1", entries: [] }],
        };

    setPlaylistError(null);
    const inserted = await handleInsertPlaylistEntry(
      insertBetweenContext.parentId,
      entry,
      insertBetweenContext.insertBeforeId,
    );

    if (inserted) {
      setInsertBetweenOpen(false);
      setInsertBetweenContext(null);
    }
  }, [handleInsertPlaylistEntry, insertBetweenContext, insertBetweenType]);

  const handleNewNodeOpenChange = useCallback((open: boolean) => {
    setNewNodeOpen(open);
    if (!open) setNewNodePreset(null);
  }, []);

  const handleAddNode = useCallback(
    async (data: NewNodeFormData) => {
      const preset = newNodePreset;
      const parentId = preset?.parentId;
      const insertBeforeId = preset?.insertBeforeId;
      const newNodeId = generateNodeId(data.species, data.title, nodesById.keys());

      setPlaylistError(null);

      const createdNode = await addNode({
        id: newNodeId,
        project_id: id,
        title: data.title,
        species: data.species,
        status: data.status,
        platforms: data.platforms,
        metadata: data.metadata,
      });

      if (parentId) {
        const parentNode = nodesById.get(parentId);
        if (parentNode && parentNode.species === "flow" && data.species === "flow") {
          const nodesForValidation = [
            ...dataNodes.filter((node) => node.id !== createdNode.id),
            createdNode,
          ];

          if (wouldCreateCycle(parentNode.id, createdNode.id, nodesForValidation)) {
            await removeNode(createdNode.id);
            setPlaylistError(`Cannot add Flow ${createdNode.id}: it would create a circular reference.`);
            return;
          }
        }

        await addEdge({
          id: edgeId(parentId, newNodeId),
          project_id: id,
          source_id: parentId,
          target_id: newNodeId,
          edge_type: "composes",
        });

        if (parentNode) {
          const existingEntries = Array.isArray(parentNode.metadata?.playlist?.entries)
            ? [...parentNode.metadata.playlist.entries]
            : [];
          const newEntry = createPlaylistEntryForSpecies(data.species, newNodeId);

          if (newEntry) {
            const existingPlaylistIds = collectReferencedNodeIds(existingEntries);
            const insertIndex = insertBeforeId ? existingPlaylistIds.indexOf(insertBeforeId) : -1;

            if (insertIndex >= 0) {
              existingEntries.splice(insertIndex, 0, newEntry);
            } else {
              existingEntries.push(newEntry);
            }
          }

          await updateNode(parentNode.id, {
            metadata: {
              ...parentNode.metadata,
              playlist: {
                entries: existingEntries,
              },
            },
          });
        }
      }

      setNewNodePreset(null);
      setNewNodeOpen(false);
    },
    [addEdge, addNode, dataNodes, id, newNodePreset, nodesById, removeNode, updateNode],
  );

  const handleNodeClick = useCallback<NodeMouseHandler>((_event, xyNode) => {
    const dataNodeId = getBaseNodeId(xyNode.id);
    const dataNode = dataNodes.find((n) => n.id === dataNodeId);
    if (!dataNode) return;
    openNode({ nodeId: dataNode.id });
    setFocus((prev) => ({ nodeId: xyNode.id, version: (prev?.version ?? 0) + 1 }));
  }, [dataNodes, openNode]);

  /**
   * Display lives per map, not per project: the patch merges into
   * `metadata.map_display[mapId]` so this map's Journey and its Recording Loop
   * keep their own answers (docs/spec/maps.md § Display Options).
   */
  const handleDisplayChange = useCallback(
    async (patch: MapDisplayOptions) => {
      // A reader cannot save the project's display: they still get to look
      // through their own, kept in this browser.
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
              [mapId]: { ...currentOverrides[mapId], ...patch },
            },
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown settings save error";
        toast.error(`Unable to save display preference: ${message}`);
      }
    },
    [canEdit, mapId, projectBundle, setReaderDisplay, updateProject],
  );

  const handleConnect = useCallback((connection: Connection) => {
    if (!connection.source || !connection.target) return;
    setPendingConnection(connection);
    setEdgeDialogOpen(true);
  }, []);

  // The dialog offers only the relationships this ordered pair admits (#317).
  // Playlist expansion duplicates a node into several visual ids, so resolve
  // back to the base node before asking what its species is.
  const pendingSpecies = useMemo(
    () => ({
      source: pendingConnection?.source
        ? nodesById.get(getBaseNodeId(pendingConnection.source))?.species ?? null
        : null,
      target: pendingConnection?.target
        ? nodesById.get(getBaseNodeId(pendingConnection.target))?.species ?? null
        : null,
    }),
    [nodesById, pendingConnection],
  );

  const handleEdgeTypeSelect = useCallback(async (edgeType: EdgeTypeId) => {
    if (!pendingConnection?.source || !pendingConnection?.target) return;
    const sourceId = getBaseNodeId(pendingConnection.source);
    const targetId = getBaseNodeId(pendingConnection.target);
    await addEdge({
      id: edgeId(sourceId, targetId),
      project_id: id,
      source_id: sourceId,
      target_id: targetId,
      edge_type: edgeType,
    });
    setEdgeDialogOpen(false);
    setPendingConnection(null);
  }, [pendingConnection, addEdge, id]);

  // Escape belongs to the panel stack while it is non-empty (PanelStack owns it).
  // Export is not here: it acts on the project, so it is registered once in the
  // project layout and works on every page, not only on this canvas.
  useKeyboardShortcuts({
    onDelete: () => {
      if (!canEdit) return;
      if (deleteNodeDialogOpen || deleteEdgeDialogOpen || newNodeOpen || insertBetweenOpen || edgeDialogOpen) return;
      // The panel you can see, not the one the URL names — with a non-node
      // panel on top there is nothing on screen to delete, and this no-ops.
      if (!topPanelNodeId) return;
      handleDeleteNodeRequest(topPanelNodeId);
    },
  });

  const journeyHandlers = useMemo(
    () => ({
      onToggleFlow: toggleFlow,
      onAddChild: canEdit ? (flowId: string) => handleAddChildNode(flowId, "view") : undefined,
      onOpenDetails: (node: DataNode) => openNode({ nodeId: node.id }),
      onZoomShot: (node: DataNode) => {
        setZoomNode(node);
        // The picture that was clicked, not the dialog's first filled slot.
        setZoomSlot(coverSlotOf(node, scopedProduct(node, scope)));
      },
      onInsertBetween: canEdit ? handleInsertBetween : undefined,
    }),
    [canEdit, handleAddChildNode, handleInsertBetween, openNode, scope, toggleFlow],
  );

  // The preview only ever opens on a view, whose product is its own or the scoped one.
  const zoomProduct = zoomNode ? scopedProduct(zoomNode, scope) : null;

  // The product this journey reads through, as a reader would name it. Falls
  // back to the id for a scope pointing at a product the project no longer
  // declares, exactly as the selector and the Library badges do.
  const productLabel = (() => {
    if (selection.productId === null) return null;
    const product = scope.productsById.get(selection.productId);
    return product ? productDisplayTitle(product) : selection.productId;
  })();

  if (nodesLoading || edgesLoading || projectLoading) {
    return <PageLoading label="graph" />;
  }

  // A canvas has no empty state to get wrong — which is exactly why it needs
  // this (#362). An unread graph draws as a blank canvas with a working New
  // node button, the most convincing "your product is gone" this app can
  // produce. Worse here than on the System map: with no bundle there is no root
  // node either, so the journey would blame a missing anchor for a read that
  // never landed.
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
        title={definition?.title ?? "Journey"}
        action={
          canEdit
            ? {
                label: "New node",
                icon: PlusIcon,
                onClick: () => { setNewNodePreset(null); setNewNodeOpen(true); },
              }
            : undefined
        }
        surfaceCard
        allNodes={dataNodes}
        allEdges={dataEdges}
        scope={scope}
        history
        onUpdate={handleNodeUpdate}
        onScreenshot={async (ops) => {
          await applyMutations(ops);
        }}
        onDelete={handleDeleteNodeRequest}
        onCreateNode={handleCreateNodeFromPanel}
        intake={intake}
        relations={relations}
        onZoomShot={(node, slot) => {
          setZoomNode(node);
          setZoomSlot(slot);
        }}
      >
        {selection.emptyReason !== null ? (
          /* An unresolved anchor under a named product is answered in words,
             never with the unanchored parentless-roots render: that fallback
             would draw whatever this product happens to own with no explanation
             of why the journey is not the journey (docs/spec/maps.md
             § Subgraph Algorithm, rule 4). */
          <div className="h-full w-full flex items-center justify-center p-6">
            <EmptyState
              message={
                selection.emptyReason === "no-anchor"
                  ? `${productLabel} has no journey anchor yet — give it a root node in Settings, or read it on the System map.`
                  : `This map is anchored on ${selection.anchorId}, which is not part of ${productLabel} — switch products, or read ${productLabel} on the System map.`
              }
              action={
                <Button asChild size="sm" variant="outline" className="cursor-pointer">
                  <Link href={`/project/${id}/maps/system`}>Open the System map</Link>
                </Button>
              }
            />
          </div>
        ) : (
          <JourneyCanvas
            dataNodes={selection.nodes}
            dataEdges={dataEdges}
            nodesById={selection.nodesById}
            composeParentByChild={selection.composeParentByChild}
            explicitRootNode={explicitRootNode}
            composeClosure={composeClosure}
            expandedFlows={expandedFlows}
            display={display}
            viewApiRelationsByViewId={viewApiRelationsByViewId}
            nodeFindings={nodeFindings}
            handlers={journeyHandlers}
            scope={scope}
            focus={focus}
            minimapColor={display.minimap_color}
            onNodeClick={handleNodeClick}
            onConnect={canEdit ? handleConnect : undefined}
            onEdgeClick={canEdit ? handleEdgeClick : undefined}
            toggled={toggled}
          />
        )}
        <MapCanvasControls>
          {playlistError && (
            // On a backing, not bare: it now floats over the canvas, where
            // red text alone would sit on top of whatever card is under it.
            <span
              className="rounded-md border bg-background px-2 py-1 text-xs text-destructive"
              role="status"
              aria-live="polite"
            >
              {playlistError}
            </span>
          )}
          <MapDisplayPopover
            value={display}
            onChange={(patch) => void handleDisplayChange(patch)}
            mapTitle={definition?.title ?? "Journey"}
          />
        </MapCanvasControls>
      </PageShell>
      <ShotPreviewDialog
        open={zoomNode !== null}
        onOpenChange={(open) => { if (!open) setZoomNode(null); }}
        node={zoomNode ?? undefined}
        slots={zoomNode ? previewSlots(zoomNode, zoomProduct) : []}
        initialSlot={zoomSlot}
        hasFormats={productWebFormats(zoomProduct).length > 0}
      />
      <NewNodeForm
        key={newNodePreset ? `preset-${newNodePreset.parentId}-${newNodePreset.species}` : "default"}
        open={newNodeOpen}
        onOpenChange={handleNewNodeOpenChange}
        onSubmit={handleAddNode}
        defaultValues={newNodePreset ?? undefined}
        products={productList}
        defaultProductId={selection.productId}
      />
      <InsertBetweenDialog
        open={insertBetweenOpen}
        onOpenChange={(open) => {
          setInsertBetweenOpen(open);
          if (!open) setInsertBetweenContext(null);
        }}
        entryType={insertBetweenType}
        onEntryTypeChange={setInsertBetweenType}
        allNodes={dataNodes}
        onSelectNode={handleInsertBetweenSelect}
        onCreateNode={handleInsertBetweenCreate}
        onInsertStructured={handleInsertBetweenStructured}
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
        open={deleteNodeDialogOpen}
        onOpenChange={(open) => {
          setDeleteNodeDialogOpen(open);
          if (!open) setDeleteNodeTarget(null);
        }}
        title={`Delete "${deleteNodeTarget?.title ?? "node"}"?`}
        description="This will permanently delete the node and all its connected edges. This action cannot be undone."
        cascadeLabel={
          deleteNodeDescendantCount > 0
            ? `Also delete ${deleteNodeDescendantCount} child node(s)`
            : undefined
        }
        cascadeChecked={deleteNodeCascade}
        onCascadeChange={setDeleteNodeCascade}
        onConfirm={handleDeleteNodeConfirm}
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
