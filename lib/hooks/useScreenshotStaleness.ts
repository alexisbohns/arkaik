"use client";

import { useMemo } from "react";
import { filledSlots, slotKeyOf, type PlatformScreenshotMeta, type ShotSlotKey } from "@arkaik/schema";
import type { PlatformId } from "@/lib/config/platforms";
import type { Node } from "@/lib/data/types";
import { useJournal } from "@/lib/hooks/useJournal";
import { useProjectId } from "@/lib/hooks/useProjectId";
import { isScreenshotStale, STALENESS_EVENT_TYPES } from "@/lib/utils/screenshot-staleness";

/**
 * The staleness flags `PlatformVariants` captions with, one per slot that holds
 * a shot, derived from the journal on every read and never stored. Shared by
 * the view's Platforms section and the acceptance's: both carry shots, and the
 * rule (`isScreenshotStale`) is the journal's, not either section's.
 *
 * Each shot is judged from its own date. A web format has no status of its own,
 * so its shot is judged against the same `web` events as its sibling's.
 *
 * The journal read is PROJECTED to the three event types the rule consults, so
 * every open panel shares one cached fetch with any other reader of the same
 * projection.
 *
 * `relatedIds` names, per platform, the other nodes whose moves stale this
 * node's shot — for a view, the covering acceptances that speak to that
 * platform (`stalenessRelatedIds`), which is how a deploy or a merge recorded
 * on an acceptance reaches the view it covers. Omitted, the rule reads the
 * node's own events only, as the acceptance's Platforms section wants. It and
 * `screenshotMeta` must be referentially stable (memoised by the caller): they
 * are memo dependencies.
 */
export function useScreenshotStaleness(
  node: Pick<Node, "id" | "metadata">,
  screenshotMeta: Partial<Record<ShotSlotKey, PlatformScreenshotMeta>>,
  relatedIds?: Partial<Record<PlatformId, readonly string[]>>,
): Partial<Record<ShotSlotKey, boolean>> {
  const projectId = useProjectId();
  const { journal } = useJournal(projectId, { types: STALENESS_EVENT_TYPES });
  return useMemo(() => {
    const out: Partial<Record<ShotSlotKey, boolean>> = {};
    for (const slot of filledSlots(node)) {
      const key = slotKeyOf(slot);
      out[key] = isScreenshotStale(screenshotMeta[key], journal, node.id, slot.platform, relatedIds?.[slot.platform]);
    }
    return out;
  }, [journal, node, relatedIds, screenshotMeta]);
}
