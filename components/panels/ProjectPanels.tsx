"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { PanelHeaderEntityId } from "@/components/graph/nodes/EntityBadges";
import { PanelStack } from "@/components/panels/PanelStack";
import { CellDetailPanel, CellDetailPanelHeader } from "@/components/panels/CellDetailPanel";
import {
  CriterionDetailPanel,
  CriterionDetailPanelHeader,
} from "@/components/panels/CriterionDetailPanel";
import {
  FindingDetailPanel,
  FindingDetailPanelHeader,
} from "@/components/panels/FindingDetailPanel";
import { NodeDetailPanel, NodeDetailPanelHeader } from "@/components/panels/NodeDetailPanel";
import type { ScreenshotPanelOp } from "@/lib/utils/screenshot-ops";
import { RawBundlePanel } from "@/components/panels/RawBundlePanel";
import { SplitAcceptanceDialog } from "@/components/panels/SplitAcceptanceDialog";
import { DuplicateNodeDialog } from "@/components/panels/DuplicateNodeDialog";
import { EmptyState } from "@/components/ui/empty-state";
import { deriveQualityMatrix, type KritikLibrary, type QualitySection, type QualityTrend, type ShotSlot } from "@arkaik/schema";
import type { Edge, Node } from "@/lib/data/types";
import { useProjectPanels } from "@/lib/hooks/useProjectPanels";
import { usePageNodePanelHost } from "@/lib/hooks/usePageCommands";
import { useProjectId } from "@/lib/hooks/useProjectId";
import { useDuplicateNode } from "@/lib/hooks/useDuplicateNode";
import { useCanEdit } from "@/lib/hooks/useProjectAccess";
import type { PanelEntry } from "@/lib/utils/panel-stack";
import { isValueEntry, panelEntryLabel, type PanelDescriptor } from "@/lib/utils/project-panels";
import type { PyramidTier } from "@/lib/utils/pyramid";
import type { ValueId } from "@/lib/config/values";
import { ValueDetailPanel, ValueDetailPanelHeader } from "@/components/pyramid/ValueDetailPanel";
import { ValuesDirectoryPanel } from "@/components/pyramid/ValuesDirectoryPanel";
import { buildFindingRows } from "@/lib/utils/quality";
import { resolveProductScope, type ProductScope } from "@/lib/utils/product-scope";
import { coveredAnchorsOf } from "@/lib/utils/where-used";
import { toast } from "sonner";
import type { AcceptanceIntake } from "@/lib/hooks/useAcceptanceIntake";
import type { NodeRelations } from "@/lib/hooks/useNodeRelations";

interface ProjectPanelsProps {
  /** The surface — canvas, board, or list. The grid's first cell. */
  children: ReactNode;
  /** The surface's accessible name. */
  surfaceLabel: string;
  /** Whether the surface renders as a card. Off unless the surface is a canvas. */
  surfaceCard?: boolean;
  /** Draw the surface straight on the page background — see `PanelStack`. */
  surfaceBare?: boolean;
  /** Fires when the columns change, so a canvas can re-frame itself. */
  onLayoutChange?: () => void;
  allNodes?: Node[];
  allEdges?: Edge[];
  /**
   * The surface's product scope, forwarded to every node panel it opens.
   *
   * A prop rather than a `useEffectiveProduct` call of its own, for the same
   * reason every surface takes one: a panel shows what the surface behind it
   * was showing, so when the deferred per-surface override lands the panel must
   * follow that surface and not the global. Optional because the shell is now
   * mounted by pages that carry no nodes at all — Settings, Maps — where the
   * only panel is the raw bundle and there is nothing to scope.
   */
  scope?: ProductScope;
  /** Whether node panels carry a History section — see `PageShell`. */
  history?: boolean;
  onUpdate?: (id: string, patch: Partial<Omit<Node, "id" | "project_id">>) => Promise<void> | void;
  /** Screenshot writes as ops (`record_screenshot` / `remove_screenshot`), forwarded to every node panel. One call is one batch: the ops land or fail together. */
  onScreenshot?: (ops: ScreenshotPanelOp[]) => Promise<void> | void;
  onDelete?: (nodeId: string) => void;
  onCreateNode?: (species: "flow" | "view", title: string) => Promise<Node>;
  onCreateAcceptanceForAnchor?: (anchor: Node, title: string) => Promise<Node>;
  /**
   * The acceptance decompose gestures (`useAcceptanceIntake`), forwarded to
   * every acceptance panel this grid opens. Omitted by pages whose panels are
   * read-only, and then the Covers list is the read-only list it always was.
   */
  intake?: AcceptanceIntake;
  /**
   * Writing a node's relations (`useNodeRelations`), forwarded to the detail
   * panel's Relations group. Absent on a read-only surface, which is what makes
   * every line there read-only and drops the empty ones.
   */
  relations?: NodeRelations;
  onZoomShot?: (node: Node, slot: ShotSlot) => void;
  /**
   * The project's Kritik state, for criterion panels.
   *
   * Absent on every page but Quality, which is the only one that opens one —
   * and a criterion panel with neither is still a panel: it says the pack is
   * not here rather than rendering blank headings. Passing them from the page
   * rather than reading `useProject` here keeps this component free of a data
   * dependency that nine of its ten callers would pay for and never use.
   */
  qualitySection?: QualitySection;
  qualityLibrary?: KritikLibrary;
  /**
   * The recorded audits, for the cell panel's arrow and History. Read by the
   * Quality page (`useQualityData`) and handed down rather than fetched here,
   * for the reason the section is: nine of this component's ten callers never
   * open a cell panel and should not pay for a journal projection on mount.
   */
  qualityTrend?: QualityTrend;
  /**
   * The scoped pyramid, for the values directory and value panels. Passed by
   * the Pyramid page alone — the only one that opens either — for the reason
   * the Kritik state is: nine callers would compute it and never use it.
   */
  pyramid?: PyramidPanelData;
}

export interface PyramidPanelData {
  tiers: PyramidTier[];
  /** The Acceptances surface filtered to one element, carrying the surface's override. */
  acceptancesHref: (valueId: ValueId) => string;
}

const NO_TIERS: PyramidTier[] = [];

const NO_NODES: Node[] = [];
const NO_EDGES: Edge[] = [];
/**
 * All products, every platform — what `resolveProductScope` answers for a
 * project that declares none, and so exactly the pre-products behaviour. Built
 * once at module scope: it is a default prop value, and a fresh object per
 * render would defeat the memoized sections downstream of it.
 */
const UNSCOPED: ProductScope = resolveProductScope(undefined, null);

/**
 * Binds the panel stack to what a panel can be. A node entry resolves its id
 * against the surface's own data and renders `NodeDetailPanel`; the raw entry
 * renders `RawBundlePanel`, which needs no surface data at all — which is why
 * pages with no nodes of their own can still host it.
 *
 * Resolving by id rather than holding a node means an edit anywhere reaches
 * every panel showing that node, and a node deleted under the stack takes its
 * panels with it.
 */
export function ProjectPanels({
  children,
  surfaceLabel,
  surfaceCard,
  surfaceBare,
  onLayoutChange,
  allNodes = NO_NODES,
  allEdges = NO_EDGES,
  scope = UNSCOPED,
  history,
  onUpdate: pageOnUpdate,
  onScreenshot: pageOnScreenshot,
  onDelete: pageOnDelete,
  onCreateNode: pageOnCreateNode,
  onCreateAcceptanceForAnchor: pageOnCreateAcceptanceForAnchor,
  intake: pageIntake,
  relations: pageRelations,
  onZoomShot,
  qualitySection,
  qualityLibrary,
  qualityTrend,
  pyramid,
}: ProjectPanelsProps) {
  const {
    entries,
    openNode,
    openCriterion,
    openFinding,
    openValue,
    closeAt,
    unwindTo,
    pruneMissingNodes,
    panelStates,
  } = useProjectPanels();

  const projectId = useProjectId();

  // Every node panel on every page writes through these, so this is where a
  // reader of a shared project loses them, whatever the page handed over: with
  // no save path each panel draws its read-only form, and Duplicate and Split
  // (which follow `onUpdate` and `intake`) go with them.
  const canEdit = useCanEdit();
  const onUpdate = canEdit ? pageOnUpdate : undefined;
  const onScreenshot = canEdit ? pageOnScreenshot : undefined;
  const onDelete = canEdit ? pageOnDelete : undefined;
  const onCreateNode = canEdit ? pageOnCreateNode : undefined;
  const onCreateAcceptanceForAnchor = canEdit ? pageOnCreateAcceptanceForAnchor : undefined;
  const intake = canEdit ? pageIntake : undefined;
  const relations = canEdit ? pageRelations : undefined;

  // Duplicate's target, alongside the split dialog's and for the same reasons:
  // the trigger is a header item, the dialog has to be in the document, and
  // `PanelStack` renders header and body through two separate render props. One
  // dialog serves every open panel.
  //
  // No `onDuplicate` prop on this component or on `PageShell`: availability
  // follows `onUpdate`, so a surface whose panels can write can duplicate, and
  // no page wires anything. Six pages each wiring their own handler is what let
  // three of them ship without the item at all.
  const [duplicateTarget, setDuplicateTarget] = useState<Node | null>(null);
  const duplicateNode = useDuplicateNode(projectId);

  // The split dialog's state lives here, above both halves of the panel.
  // Its trigger is a header item and the dialog itself has to be in the
  // document, and `PanelStack` renders header and body through two separate
  // render props — so neither half can hold it. One dialog for the whole stack,
  // not one per open panel: two open acceptance panels used to mount two.
  const [splitTarget, setSplitTarget] = useState<Node | null>(null);

  const nodesById = useMemo(() => new Map(allNodes.map((node) => [node.id, node])), [allNodes]);

  // A page that hands this stack its nodes can show a node panel; one that
  // passes none (Overview, Settings) resolves no node entry at all. The ⌘K
  // palette reads this to choose between opening a node here and taking it to
  // the Library. Keyed on the prop being given, not on it being non-empty: an
  // empty list is the loading window, and the panel opens once nodes arrive.
  usePageNodePanelHost(allNodes !== NO_NODES);

  // A set, rebuilt only when the nodes change. `nodesById.keys()` would be a
  // fresh one-shot iterator per render of THIS component — and the dialog
  // re-renders on every keystroke without it, so it would read an exhausted
  // iterator and find no id taken.
  const nodeIds = useMemo(() => new Set(nodesById.keys()), [nodesById]);

  // Denormalized here rather than inside the criterion panel, which cannot
  // memoize it: `react-hooks/preserve-manual-memoization` is an error, and it
  // refuses the memo that would wrap the whole derivation down there — see the
  // note in `CriterionDetailPanel`. Once per stack rather than once per open
  // criterion is also the right altitude for it: the rows are a property of the
  // section, not of any one criterion. Every page but Quality passes no section
  // at all, and `buildFindingRows` over an absent one is two empty maps and an
  // empty array, so the nine callers that will never open a criterion panel pay
  // effectively nothing for it.
  const qualityFindings = useMemo(
    () => buildFindingRows(qualitySection, qualityLibrary),
    [qualitySection, qualityLibrary],
  );

  // The scored matrix, once per stack, for the same reason the findings are
  // denormalized here: a cell panel must show the number the card it was opened
  // from shows, and the only way to guarantee that is for both to read one
  // `deriveQualityMatrix`. Over an absent section it is a walk of two empty
  // arrays, so the pages that never open a cell panel pay nothing for it.
  const qualityMatrix = useMemo(
    () => deriveQualityMatrix({ quality: qualitySection }, qualityLibrary),
    [qualitySection, qualityLibrary],
  );

  // An empty list is the loading window, not a deleted project — pruning then
  // would close a panel restored from `?node=` before its node ever arrived.
  // It is also what every page that passes no nodes at all looks like.
  useEffect(() => {
    if (nodesById.size === 0) return;
    pruneMissingNodes(new Set(nodesById.keys()));
  }, [nodesById, pruneMissingNodes]);

  // One label function for the crumbs, the close button and the collapsed rail.
  // See `panelEntryLabel`: only a node entry's key is a node id, which is why
  // only a node entry is put to the title lookup.
  const labelOf = useCallback(
    (entry: PanelEntry<PanelDescriptor>) => panelEntryLabel(entry, (id) => nodesById.get(id)?.title),
    [nodesById],
  );

  const requestCloseAt = useCallback(
    (index: number, resume: () => void) => {
      const entry = entries[index];
      if (!entry) return true;
      return panelStates[entry.instanceId]?.requestClose(resume) ?? true;
    },
    [entries, panelStates],
  );

  // The acceptance the split dialog is standing in, re-resolved by id: the
  // state holds the node as it was when the menu item fired, and an edit
  // landing under an open dialog must not leave it seeding a stale title.
  const splitNode = splitTarget ? nodesById.get(splitTarget.id) ?? splitTarget : null;
  // What the dialog's sentence about what carries over needs. Its own walk,
  // through the same `coveredAnchorsOf` every other surface uses, so there is
  // one definition of what "covered" means — memoized because it is a walk of
  // every edge in the project, and without this it re-ran on every render for
  // as long as the dialog stayed open (a keystroke in it is a render here).
  const splitAnchorCount = useMemo(
    () => (splitNode ? coveredAnchorsOf(splitNode, allNodes, allEdges).length : 0),
    [splitNode, allNodes, allEdges],
  );

  return (
    <>
      <PanelStack<PanelDescriptor>
        entries={entries}
        surfaceLabel={surfaceLabel}
        surfaceCard={surfaceCard}
        surfaceBare={surfaceBare}
        // The values directory is the Pyramid's resting panel: its body opens on
        // its own tools, and a header naming it and offering to close it is a
        // row spent on nothing. Its body is four tier cards, so no card of its
        // own around them either.
        headerless={(entry) => entry.payload.kind === "values"}
        bare={(entry) => entry.payload.kind === "values"}
        onLayoutChange={onLayoutChange}
        labelOf={labelOf}
        accentOf={(entry) => panelStates[entry.instanceId]?.accent}
        requestCloseAt={requestCloseAt}
        renderHeader={(entry) => {
          if (entry.payload.kind === "raw")
            return <span className="truncate text-sm font-medium">Raw bundle</span>;

          // Never drawn — the directory is `headerless` above — but the render
          // prop must still answer for every kind.
          if (entry.payload.kind === "values") return null;

          if (entry.payload.kind === "value") return <ValueDetailPanelHeader valueId={entry.payload.valueId} />;

          if (entry.payload.kind === "cell")
            return (
              <CellDetailPanelHeader
                domain={entry.payload.domain}
                surface={entry.payload.surface}
                library={qualityLibrary}
                section={qualitySection}
              />
            );

          if (entry.payload.kind === "finding")
            return (
              <FindingDetailPanelHeader
                findingId={entry.payload.findingId}
                findings={qualityFindings}
                section={qualitySection}
              />
            );

          if (entry.payload.kind === "criterion")
            return (
              <CriterionDetailPanelHeader
                criterionId={entry.payload.criterionId}
                surface={entry.payload.surface}
                library={qualityLibrary}
                section={qualitySection}
              />
            );

          const node = nodesById.get(entry.key);
          return node ? (
            <NodeDetailPanelHeader
              node={node}
              // What the header's product chip needs: the scope's menu, the
              // save path, and the graph an acceptance's product derives from.
              scope={scope}
              onUpdate={onUpdate}
              allNodes={allNodes}
              allEdges={allEdges}
              // Opens the dialog; it does not write. Gated on `onUpdate` — the
            // same say the surface has over every other edit in the panel.
            onDuplicate={onUpdate ? () => setDuplicateTarget(node) : undefined}
              onDelete={onDelete}
              // Acceptances only, and only where the decompose gestures exist:
              // splitting is a write, and a read-only surface passes no `intake`.
              onSplit={
                intake && node.species === "acceptance" ? () => setSplitTarget(node) : undefined
              }
            />
          ) : (
            <PanelHeaderEntityId id={entry.key} />
          );
        }}
        renderBody={(entry, index) => {
          if (entry.payload.kind === "raw") {
            return <RawBundlePanel projectId={projectId} instanceId={entry.instanceId} />;
          }

          if (entry.payload.kind === "values") {
            const above = entries[index + 1];
            return (
              <ValuesDirectoryPanel
                tiers={pyramid?.tiers ?? NO_TIERS}
                platforms={scope.platforms}
                selectedValue={above && isValueEntry(above) ? above.payload.valueId : null}
                // Above the directory, never in place of it: sweeping the list
                // refreshes the one value panel beside it.
                onSelect={(valueId, label) => openValue(valueId, label, index + 1)}
              />
            );
          }

          if (entry.payload.kind === "value") {
            const { valueId } = entry.payload;
            return (
              <ValueDetailPanel
                // Per element: the body holds no state worth carrying from one
                // element to the next, and its scroll should start at the top.
                key={valueId}
                valueId={valueId}
                tiers={pyramid?.tiers ?? NO_TIERS}
                allNodes={allNodes}
                allEdges={allEdges}
                nodesById={nodesById}
                scope={scope}
                acceptancesHref={pyramid?.acceptancesHref(valueId) ?? `/project/${projectId}/acceptances`}
                // Above this panel: the value slides left and the acceptance
                // takes the right column, and closing it puts the value back.
                onOpenAcceptance={(acceptance) => openNode({ nodeId: acceptance.id }, index + 1)}
              />
            );
          }

          if (entry.payload.kind === "cell") {
            const { domain, surface } = entry.payload;
            return (
              <CellDetailPanel
                domain={domain}
                surface={surface}
                library={qualityLibrary}
                section={qualitySection}
                cell={qualityMatrix.matrix[domain]?.[surface] ?? null}
                trend={qualityTrend}
                findings={qualityFindings}
                projectId={projectId}
                // Above this panel, never in place of it — the rule every other
                // navigation in the stack follows, and the reason the trail still
                // reads back to the cell the reader came from.
                onOpenFinding={(findingId) => openFinding(findingId, index + 1)}
                onOpenCriterion={(criterionId, criterionSurface) =>
                  openCriterion(criterionId, criterionSurface, index + 1)
                }
              />
            );
          }

          if (entry.payload.kind === "finding") {
            return (
              <FindingDetailPanel
                findingId={entry.payload.findingId}
                findings={qualityFindings}
                section={qualitySection}
                library={qualityLibrary}
                nodesById={nodesById}
                // Above this panel, never in place of it — the rule every other
                // navigation in the stack follows, so the trail still reads back
                // to the finding the reader came from.
                //
                // Closing that node panel, or Back past it, leaves this finding
                // standing: a missing `?node=` takes node panels down and keeps
                // the addressless ones beneath them (`keepBelowNodes`).
                onOpenNode={(nodeId) => openNode({ nodeId }, index + 1)}
                onOpenCriterion={(criterionId, criterionSurface) =>
                  openCriterion(criterionId, criterionSurface, index + 1)
                }
              />
            );
          }

          if (entry.payload.kind === "criterion") {
            return (
              <CriterionDetailPanel
                criterionId={entry.payload.criterionId}
                surface={entry.payload.surface}
                library={qualityLibrary}
                section={qualitySection}
                findings={qualityFindings}
                // From this panel's own depth, like every other navigation in
                // the stack: following a finding opens its panel ABOVE the
                // criterion rather than in place of it, which is what depth 0
                // would do.
                onOpenFinding={(findingId) => openFinding(findingId, index + 1)}
              />
            );
          }

          const node = nodesById.get(entry.key);

          // Say so rather than dropping the entry. Suppression would collapse
          // three cases nothing here can tell apart — a page that carries no
          // nodes at all, a page whose nodes have not arrived yet (the same
          // window the prune above refuses to act in), and an id that names
          // nothing — and in every one of them the trail and the `?node=` URL
          // would still promise a panel the user cannot see. It also spares the
          // loading case a body that flickers in and out.
          if (!node)
            return (
              <div className="min-h-0 flex-1 overflow-y-auto p-5 lg:p-6">
                <EmptyState
                  message="This page has no node with that id — it may live on another surface, or it may no longer exist."
                  action={
                    <Link
                      href={`/project/${projectId}/library`}
                      className="text-sm underline underline-offset-4"
                    >
                      Look for it in the Library
                    </Link>
                  }
                />
              </div>
            );

          return (
            <NodeDetailPanel
              // Per record, not per slot. A slot is refreshed in place onto a
              // different node, and the panel holds one piece of state that
              // must not cross that line: its shared latest-metadata write
              // base. Every child of it that holds state is already remounted
              // on `node.id`, by its own key or by a keyed ancestor; this is
              // that same rule reaching the component that now holds state of
              // its own.
              key={node.id}
              node={node}
              scope={scope}
              initialPlatform={entry.payload.initialPlatform}
              onUpdate={onUpdate}
              allNodes={allNodes}
              allEdges={allEdges}
              history={history}
              onNavigate={(target) => openNode({ nodeId: target.id }, index + 1)}
              onCreateNode={onCreateNode}
              onCreateAcceptanceForAnchor={onCreateAcceptanceForAnchor}
              intake={intake}
              relations={relations}
              onZoomShot={onZoomShot}
              onScreenshot={onScreenshot}
              findings={qualityFindings}
              // From this panel's own depth, the rule every navigation in the
              // stack follows: a finding opened out of a node sits ABOVE that
              // node rather than replacing it, so the trail still reads back to
              // the node the reader came from.
              onOpenFinding={(findingId) => openFinding(findingId, index + 1)}
            />
          );
        }}
        onCloseAt={closeAt}
        onUnwindTo={unwindTo}
      >
        {children}
      </PanelStack>
      <DuplicateNodeDialog
        node={duplicateTarget}
        onOpenChange={(next) => { if (!next) setDuplicateTarget(null); }}
        existingIds={nodeIds}
        onSubmit={duplicateNode}
      />
      {/* One dialog for the whole stack, a sibling of it rather than a child of
          any panel — two open acceptance panels used to mount two. */}
      {intake && splitNode && (
        <SplitAcceptanceDialog
          open
          onOpenChange={(next) => { if (!next) setSplitTarget(null); }}
          title={splitNode.title}
          anchorCount={splitAnchorCount}
          // Not `run`: the dialog has to know whether the write landed, so
          // that a failure leaves the rows on screen instead of discarding
          // them. Reported here all the same, then rethrown.
          onSubmit={async (titles) => {
            try {
              await intake.split(splitNode, titles);
            } catch (err) {
              toast.error("Couldn't split the acceptance.");
              console.error(err);
              throw err;
            }
          }}
        />
      )}
    </>
  );
}
