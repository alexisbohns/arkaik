"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { FormatId, Node, ShotSlot } from "@arkaik/schema";
import { fileShotOps, sendShotOps, type ScreenshotPanelOp } from "@/lib/utils/screenshot-ops";

export interface ShotWrites {
  /**
   * An op is in flight, so every control holds: a status or notes patch spreads
   * the pre-op `node.metadata`, and `update_node` replaces metadata wholesale,
   * so a note typed during the window would overwrite the fresh slot.
   */
  busy: boolean;
  onRecordScreenshot?: (slot: ShotSlot, form: "url" | "data", value: string) => Promise<boolean>;
  onRemoveScreenshot?: (slot: ShotSlot) => Promise<boolean>;
  onFileShot?: (format: FormatId) => Promise<boolean>;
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
 *
 * Each writer answers whether the shot landed. A refusal is a toast, so a caller
 * only has to hold back what should follow a success.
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

  const send = onScreenshot;
  async function run(action: Parameters<typeof sendShotOps>[0], ops: ScreenshotPanelOp[]) {
    setInFlight((count) => count + 1);
    try {
      return await sendShotOps(action, ops, send, (message) => toast.error(message));
    } finally {
      setInFlight((count) => count - 1);
    }
  }

  return {
    busy,
    onRecordScreenshot: (slot, form, value) =>
      run("record", [{ op: "record_screenshot", node_id: node.id, ...addressOf(slot), source: "manual", form, value }]),
    onRemoveScreenshot: (slot) => run("remove", [{ op: "remove_screenshot", node_id: node.id, ...addressOf(slot) }]),
    onFileShot: async (format) => {
      const ops = fileShotOps(node, format);
      return ops !== null && run("file", ops);
    },
  };
}
