"use client";

import { useState } from "react";
import type { FormatId, Node, ShotSlot } from "@arkaik/schema";
import { fileShotOps, type ScreenshotPanelOp } from "@/lib/utils/screenshot-ops";

export interface ShotWrites {
  /**
   * An op is in flight, so every control holds: a status or notes patch spreads
   * the pre-op `node.metadata`, and `update_node` replaces metadata wholesale,
   * so a note typed during the window would overwrite the fresh slot.
   */
  busy: boolean;
  onRecordScreenshot?: (slot: ShotSlot, form: "url" | "data", value: string) => void;
  onRemoveScreenshot?: (slot: ShotSlot) => void;
  onFileShot?: (format: FormatId) => void;
}

/** An op's address for a slot. A plain slot sends no `format` key at all: the door refuses a `null` one. */
function addressOf(slot: ShotSlot) {
  return { platform: slot.platform, ...(slot.format !== null ? { format: slot.format } : {}) };
}

/**
 * The screenshot writes a node panel's Platforms section hands `PlatformVariants`,
 * shared by the view's and the acceptance's. Each one is a single batch through
 * `onScreenshot`. Without it (a read-only surface) there are no writers at all,
 * which is what makes the editor draw no control.
 */
export function useShotWrites(
  node: Node,
  onScreenshot: ((ops: ScreenshotPanelOp[]) => Promise<void> | void) | undefined,
): ShotWrites {
  // A count, not a flag: files dropped on two formats at once are two batches, and
  // the first to finish must not release the controls while the second runs.
  const [inFlight, setInFlight] = useState(0);
  const busy = inFlight > 0;
  if (!onScreenshot) return { busy };

  async function run(ops: ScreenshotPanelOp[]) {
    setInFlight((count) => count + 1);
    try {
      await onScreenshot?.(ops);
    } finally {
      setInFlight((count) => count - 1);
    }
  }

  return {
    busy,
    onRecordScreenshot: (slot, form, value) => {
      void run([{ op: "record_screenshot", node_id: node.id, ...addressOf(slot), source: "manual", form, value }]);
    },
    onRemoveScreenshot: (slot) => {
      void run([{ op: "remove_screenshot", node_id: node.id, ...addressOf(slot) }]);
    },
    onFileShot: (format) => {
      const ops = fileShotOps(node, format);
      if (ops) void run(ops);
    },
  };
}
