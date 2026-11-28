"use client";

import { useMemo, useState } from "react";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import type { Node as DataNode } from "@/lib/data/types";
import { useNodes } from "@/lib/hooks/useNodes";
import { useEdges } from "@/lib/hooks/useEdges";
import { useProjectId } from "@/lib/hooks/useProjectId";
import { useProjectPanels } from "@/lib/hooks/useProjectPanels";
import { useProject } from "@/lib/hooks/useProject";
import { useCanEdit } from "@/lib/hooks/useProjectAccess";
import { useJournal } from "@/lib/hooks/useJournal";
import { useEffectiveProduct } from "@/lib/hooks/useProductScope";
import { useDisplayPreferences } from "@/lib/hooks/useDisplayPreferences";
import { DecisionFilterBar, type DecisionStatusFilter } from "@/components/decisions/DecisionFilterBar";
import { DecisionLog } from "@/components/decisions/DecisionLog";
import { DecisionsHero } from "@/components/decisions/DecisionsHero";
import { PageError } from "@/components/layout/PageError";
import { PageLoading } from "@/components/layout/PageLoading";
import { PageShell } from "@/components/layout/PageShell";
import { PageSurface } from "@/components/layout/PageSurface";
import { generateNodeId } from "@/lib/utils/id";
import { withDecisionStatus } from "@/lib/utils/decision";
import { buildDecisionLog } from "@/lib/utils/decision-log";
import { dynaPuff } from "@/lib/font-display";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { lifecycleStatusForDecision } from "@arkaik/schema";

/**
 * Only `node.created`: the log reads it for each decision's "recorded on" date
 * (the log model's `createdTsFrom`) and nothing else from the journal.
 */
const DECISION_EVENT_TYPES = ["node.created"] as const;

export default function ProjectDecisionsPage() {
  const id = useProjectId();

  const { openNode } = useProjectPanels();
  // A reader of a shared project reads the log; deciding is the owner's.
  const canEdit = useCanEdit();
  const { nodes: dataNodes, loading: nodesLoading, error: nodesError, reload: reloadNodes, updateNode, addNode, applyMutations } = useNodes(id);
  const { edges: dataEdges, loading: edgesLoading, error: edgesError, reload: reloadEdges } = useEdges(id);
  const { project: projectBundle, error: projectError, reload: reloadProject } = useProject(id);
  const { journal, error: journalError, reload: reloadJournal } = useJournal(id, { types: DECISION_EVENT_TYPES });
  const scope = useEffectiveProduct(id, projectBundle);

  const [newOpen, setNewOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  // Owned here, not in `DecisionLog`: the toolbar and the log are siblings, so
  // the filter they share belongs to the page that mounts both.
  const [statusFilter, setStatusFilter] = useState<DecisionStatusFilter>("all");
  // Plain state, undebounced: unlike the Acceptances bar this filter never
  // reaches the URL, so there is no round trip for a keystroke to race.
  const [search, setSearch] = useState("");
  // Expanded by default, as the Changelog is: a decision's rationale is the
  // reason the record exists, so the fold is for scanning back through a long
  // log rather than the state you arrive in.
  const [detailed, setDetailed] = useState(true);
  // Quarter or status: remembered per project, like the Delivery board's card
  // display — a way this reader likes to read the log, not a filter.
  const [{ decisionGrouping }, setDisplay] = useDisplayPreferences(id);

  const decisions = useMemo(
    () => dataNodes.filter((node) => node.species === "decision"),
    [dataNodes],
  );
  const nodesById = useMemo(() => new Map(dataNodes.map((n) => [n.id, n])), [dataNodes]);

  // The hero and the toolbar read the page-level facts (counts, open calls,
  // latest, chains) from the same model the log renders.
  const log = buildDecisionLog({
    decisions,
    allEdges: dataEdges,
    allNodes: dataNodes,
    journal,
    statusFilter,
    search,
    detailed,
  });

  function handleSelectNode(node: DataNode) {
    openNode({ nodeId: node.id });
  }

  async function handleNodeUpdate(nodeId: string, patch: Partial<Omit<DataNode, "id" | "project_id">>) {
    await updateNode(nodeId, patch);
  }

  // A new decision is born proposed; the lifecycle status carries the synced
  // value from day one (proposed → discovery, spec §2). Decisions carry no
  // platforms — availability is not a tracked dimension for them.
  async function handleCreateDecision() {
    const title = newTitle.trim();
    if (title === "") return;
    setNewOpen(false);
    setNewTitle("");
    try {
      const created = await addNode({
        id: generateNodeId("decision", title, nodesById.keys()),
        project_id: id,
        species: "decision",
        title,
        status: lifecycleStatusForDecision("proposed"),
        platforms: [],
        metadata: withDecisionStatus(undefined, "proposed"),
      });
      handleSelectNode(created);
    } catch (err) {
      toast.error("Couldn't create the decision.");
      console.error(err);
    }
  }

  if (nodesLoading || edgesLoading) {
    return <PageLoading label="decisions" />;
  }

  // Before `DecisionLog`, never after (#362): fed an empty list it draws its own
  // "no decisions" body under a header reading "0 total", which is a decision
  // log that looks erased rather than unread.
  const loadError = nodesError ?? edgesError ?? projectError ?? journalError;
  if (loadError) {
    return (
      <PageError
        label="decisions"
        message={loadError}
        onRetry={() => {
          void reloadNodes();
          void reloadEdges();
          void reloadProject();
          void reloadJournal();
        }}
      />
    );
  }

  return (
    <>
      <PageShell
        title="Decisions"
        action={canEdit ? { label: "New decision", icon: PlusIcon, onClick: () => setNewOpen(true) } : undefined}
        allNodes={dataNodes}
        allEdges={dataEdges}
        scope={scope}
        history
        onUpdate={handleNodeUpdate}
        onScreenshot={async (op) => {
          await applyMutations([op]);
        }}
      >
        <PageSurface
          // `--font-display` for the Expressive jumbo figures (app/m3/decisions.css).
          contentClassName={cn("flex flex-col gap-4", dynaPuff.variable)}
          toolbar={
            <DecisionFilterBar
              search={search}
              onSearchChange={setSearch}
              status={statusFilter}
              onStatusChange={setStatusFilter}
              total={log.total}
              counts={log.counts}
              detailed={detailed}
              onDetailedChange={setDetailed}
              grouping={decisionGrouping}
              onGroupingChange={(grouping) => setDisplay({ decisionGrouping: grouping })}
            />
          }
        >
          <DecisionsHero
            log={log}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            onNew={canEdit ? () => setNewOpen(true) : undefined}
          />
          <DecisionLog
            decisions={decisions}
            allEdges={dataEdges}
            allNodes={dataNodes}
            journal={journal}
            onSelect={handleSelectNode}
            statusFilter={statusFilter}
            search={search}
            detailed={detailed}
            grouping={decisionGrouping}
          />
        </PageSurface>
      </PageShell>
      <Dialog open={newOpen} onOpenChange={setNewOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New decision</DialogTitle>
            <DialogDescription className="sr-only">
              Name the decision — the What. Context, consequences, and status are set in its panel.
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void handleCreateDecision();
            }}
          >
            <Input
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Short decision statement — the What"
              aria-label="Decision title"
              autoFocus
            />
            <Button type="submit" disabled={newTitle.trim() === ""}>
              Create
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
