"use client";

import { useEffect, useMemo, useState } from "react";
import { screenshotHistory, shotAt, slotKeyOf, type ShotSlot } from "@arkaik/schema";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  FORMAT_ICONS,
  PLATFORM_ICONS,
  STATUS_ICONS,
  STATUS_STYLES,
  STATUS_LABELS,
} from "@/components/graph/nodes/node-styles";
import { platformLabel, slotLabel } from "@/lib/config/platforms";
import type { StatusId } from "@/lib/config/statuses";
import type { Node, PlatformStatusMap, PlatformNotesMap } from "@/lib/data/types";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
// The class only — these three are read-only display pairs, not form fields,
// so they take the micro-label style without claiming to label a control.
import { FIELD_LABEL_CLASS } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { GUARDED_HOTKEY, useShortcut } from "@/lib/hooks/useShortcut";
import { useJournal } from "@/lib/hooks/useJournal";
import { useProjectId } from "@/lib/hooks/useProjectId";
import { formatShotDate, UNFILED_SHOT } from "@/lib/utils/screenshot-ops";

export interface ShotPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  node?: Node;
  /** What the dialog pages, in order (`previewSlots`): a filled slot is a picture, an empty one a dimmed tab. */
  slots: ShotSlot[];
  /** Opened on; absent, the first slot holding a shot. */
  initialSlot?: ShotSlot;
  /** The product declares web formats, so a plain web shot is an unfiled one. */
  hasFormats?: boolean;
}

/** An empty slot list still needs something to stand on; nothing reads as a shot there. */
const NO_SLOT: ShotSlot = { platform: "web", format: null };

export function ShotPreviewDialog({
  open,
  onOpenChange,
  node,
  slots,
  initialSlot,
  hasFormats = false,
}: ShotPreviewDialogProps) {
  const platformStatuses: PlatformStatusMap = (node?.metadata?.platformStatuses as PlatformStatusMap) ?? {};
  const platformNotes: PlatformNotesMap = (node?.metadata?.platformNotes as PlatformNotesMap) ?? {};

  // Counted over the slots: a shot on a platform the node does not list is paged too.
  const multi = new Set(slots.map((slot) => slot.platform)).size > 1;
  const filled = node ? slots.filter((slot) => shotAt(node, slot) !== undefined) : [];
  const opening = initialSlot ?? filled[0] ?? slots[0] ?? NO_SLOT;

  const [activeSlot, setActiveSlot] = useState<ShotSlot>(opening);
  const activeKey = slotKeyOf(activeSlot);

  // Reset the active slot when the dialog opens on a new node or slot
  const initialKey = initialSlot && slotKeyOf(initialSlot);
  useEffect(() => {
    if (open) setActiveSlot(opening);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, node?.id, initialKey]);

  const isUnfiled = (slot: ShotSlot) => hasFormats && slot.platform === "web" && slot.format === null;
  const labelOf = (slot: ShotSlot) => (isUnfiled(slot) ? UNFILED_SHOT.label : slotLabel(slot, multi));
  const iconOf = (slot: ShotSlot) => (slot.format === null ? PLATFORM_ICONS[slot.platform] : FORMAT_ICONS[slot.format]);
  // A step may land on another format of the same platform.
  const stepNoun = slots.some((slot) => slot.format !== null) ? "screenshot" : "platform";

  const currentIndex = filled.findIndex((slot) => slotKeyOf(slot) === activeKey);

  /** Page the gallery by one, wrapping at both ends; from a slot with no shot, in to the near end. */
  function step(by: 1 | -1) {
    if (filled.length <= 1) return;
    const from = currentIndex === -1 && by === -1 ? 0 : currentIndex;
    setActiveSlot(filled[(from + by + filled.length) % filled.length]);
  }
  const goToPrev = () => step(-1);
  const goToNext = () => step(1);

  /**
   * Arrow keys page the **gallery** — the slots that actually have a
   * screenshot — which is a different set from the tab strip's, and the reason
   * the two have to be kept apart now that the strip is real Radix tabs.
   *
   * Inside the strip, arrows belong to the WAI-ARIA tabs contract and Radix
   * already handles them (roving tabindex over every slot, shot or not).
   * These chords listen on `document`, so without the guard both would fire on one
   * keypress and the selection would jump two places at once. Everywhere else in
   * the dialog — the image, the close button, the dots — arrows still mean
   * "next screenshot", which is what they have always meant here.
   */
  const inTabStrip = (event: KeyboardEvent) =>
    (event.target as Element | null)?.closest?.('[data-slot="tabs-list"]') != null;
  const arrowOptions = { ...GUARDED_HOTKEY, ignoreInputs: false, enabled: open };

  useShortcut(
    "shot-prev",
    (event) => {
      if (inTabStrip(event)) return;
      event.preventDefault();
      goToPrev();
    },
    arrowOptions,
  );
  useShortcut(
    "shot-next",
    (event) => {
      if (inTabStrip(event)) return;
      event.preventDefault();
      goToNext();
    },
    arrowOptions,
  );

  const currentScreenshot = node && shotAt(node, activeSlot);
  // Status and notes belong to the platform: every web format shows the same ones.
  // A platform the node does not list has a picture here, but no status of its own.
  const listed = node?.platforms.includes(activeSlot.platform) ?? false;
  const currentStatus = platformStatuses[activeSlot.platform] ?? node?.status ?? ("idea" as StatusId);
  const currentNotes = platformNotes[activeSlot.platform] ?? "";
  const StatusIcon = STATUS_ICONS[currentStatus] ?? STATUS_ICONS.idea;
  const statusStyles = STATUS_STYLES[currentStatus] ?? STATUS_STYLES.idea;

  if (!node) return null;

  const ActiveIcon = iconOf(activeSlot);

  /**
   * The sidebar's readout — status and notes change with the selected slot's
   * platform, earlier shots with the slot itself, so this is what the tab strip
   * actually controls and what `TabsContent` wraps when there is a strip at all.
   */
  const metadata = (
    <>
      {/* Node title */}
      <div>
        <h3 className="text-sm font-semibold leading-tight">{node.title}</h3>
      </div>

      {/* Platform & Status */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className={FIELD_LABEL_CLASS}>Status</span>
          {listed ? (
            <span className="inline-flex items-center gap-1.5 text-xs">
              <StatusIcon className={`size-3.5 ${statusStyles.badge}`} />
              {STATUS_LABELS[currentStatus]}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">Not on {platformLabel(activeSlot.platform)}</span>
          )}
        </div>
      </div>

      {/* Description */}
      {node.description && (
        <div className="flex flex-col gap-1.5">
          <span className={FIELD_LABEL_CLASS}>Description</span>
          <p className="text-xs text-foreground leading-relaxed">
            {node.description}
          </p>
        </div>
      )}

      {/* Platform notes */}
      {currentNotes && (
        <div className="flex flex-col gap-1.5">
          <span className={FIELD_LABEL_CLASS}>Notes</span>
          <p className="text-xs text-foreground leading-relaxed whitespace-pre-wrap">
            {currentNotes}
          </p>
        </div>
      )}

      <EarlierShots node={node} slot={activeSlot} current={currentScreenshot} />

      {/* Gallery indicator */}
      {filled.length > 1 && (
        <div className="flex items-center justify-center gap-1.5 pt-2">
          {filled.map((slot) => (
            <button
              key={slotKeyOf(slot)}
              type="button"
              onClick={() => setActiveSlot(slot)}
              className={`size-1.5 rounded-full transition-colors ${
                slotKeyOf(slot) === activeKey ? "bg-foreground" : "bg-muted-foreground/30"
              }`}
              aria-label={isUnfiled(slot) ? `View the ${UNFILED_SHOT.noun}` : `View ${labelOf(slot)} screenshot`}
            />
          ))}
        </div>
      )}
    </>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* The shared `DialogContent`, not a hand-rebuilt overlay + content pair
          (audit `shadcn-1`). The only thing the copy bought was placing the
          close button in the sidebar header instead of the top-right corner,
          which `showCloseButton={false}` now buys without duplicating the
          wrapper's class strings. The overrides undo the wrapper's default
          padded grid card: this dialog is an edge-to-edge two-pane layout, and
          tailwind-merge lets `max-w-5xl` beat `max-w-lg`. */}
      <DialogContent
        showCloseButton={false}
        className="block w-[90vw] max-w-5xl gap-0 overflow-hidden p-0"
      >
        <DialogTitle className="sr-only">{node.title} — Screenshot Preview</DialogTitle>

        <div className="flex flex-col md:flex-row max-h-[85vh]">
          {/* Main image area */}
          <div className="relative flex flex-1 items-center justify-center bg-muted/30 min-h-[300px] md:min-h-0 p-6">
            {currentScreenshot ? (
              <img
                src={currentScreenshot}
                alt={`${node.title} — ${isUnfiled(activeSlot) ? UNFILED_SHOT.noun : `${labelOf(activeSlot)} screenshot`}`}
                className="max-h-[70vh] max-w-full object-contain rounded-md"
              />
            ) : (
              <div className="flex flex-col items-center gap-2 text-muted-foreground">
                <span className="text-sm">No screenshot for {labelOf(activeSlot)}</span>
              </div>
            )}

            {/* Prev/Next arrows */}
            {filled.length > 1 && (
              <>
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute left-2 top-1/2 -translate-y-1/2 size-8 bg-background/80 backdrop-blur-sm cursor-pointer"
                  onClick={goToPrev}
                  aria-label={`Previous ${stepNoun}`}
                >
                  <ChevronLeft className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute right-2 top-1/2 -translate-y-1/2 size-8 bg-background/80 backdrop-blur-sm cursor-pointer"
                  onClick={goToNext}
                  aria-label={`Next ${stepNoun}`}
                >
                  <ChevronRight className="size-4" />
                </Button>
              </>
            )}
          </div>

          {/* Metadata sidebar */}
          <div className="flex flex-col w-full md:w-72 border-t md:border-t-0 md:border-l border-border bg-background overflow-y-auto">
            {/* Header with active slot + close button */}
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border shrink-0">
              <span className="inline-flex items-center gap-2 text-sm font-medium">
                <ActiveIcon className="size-4" />
                {labelOf(activeSlot)}
              </span>
              <DialogClose asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0 text-muted-foreground cursor-pointer"
                  aria-label="Close"
                >
                  <X className="size-4" />
                </Button>
              </DialogClose>
            </div>

            {slots.length > 1 ? (
              // `contents` so the Radix root adds no box of its own: the strip
              // and the panel stay direct rows of the sidebar column they were
              // before, and only the roles and the keyboard change.
              <Tabs
                variant="underline"
                value={activeKey}
                onValueChange={(value) => {
                  const slot = slots.find((candidate) => slotKeyOf(candidate) === value);
                  if (slot) setActiveSlot(slot);
                }}
                className="contents"
              >
                <TabsList className="shrink-0">
                  {slots.map((slot) => {
                    const SlotIcon = iconOf(slot);
                    const hasShot = shotAt(node, slot) !== undefined;

                    return (
                      <TabsTrigger
                        key={slotKeyOf(slot)}
                        value={slotKeyOf(slot)}
                        // Dimmed, not disabled: a slot with no shot is still
                        // worth opening — the panel then says so, and says what
                        // status and notes it has.
                        className={`flex-1 py-2 ${!hasShot ? "opacity-50" : ""}`}
                      >
                        <SlotIcon className="size-3.5" />
                        {labelOf(slot)}
                      </TabsTrigger>
                    );
                  })}
                </TabsList>
                <TabsContent value={activeKey} className="flex flex-col gap-4 p-4">
                  {metadata}
                </TabsContent>
              </Tabs>
            ) : (
              // One slot, so there is no strip — and no `TabsContent`
              // either, whose `aria-labelledby` would point at a tab that does
              // not exist.
              <div className="flex flex-col gap-4 p-4">{metadata}</div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface EarlierShot {
  id: string;
  url: string;
  label: string;
}

/**
 * The slot's earlier recordings, newest first. A child of the dialog so the
 * journal projection is read only while the dialog is mounted, not on every
 * surface that merely holds a closed one.
 *
 * "Earlier" is decided by identity with the slot, not by position: every
 * `screenshot.recorded` whose url is not the slot's current value. Only the
 * `url` form reaches the strip — a bundle path would render as a broken image
 * in the hosted app, and a data URI carries no url (its bytes live in the
 * snapshot only).
 */
function EarlierShots({
  node,
  slot,
  current,
}: {
  node: Node;
  slot: ShotSlot;
  current: string | undefined;
}) {
  const projectId = useProjectId();
  const { journal } = useJournal(projectId, { types: ["screenshot.recorded", "screenshot.removed"] });

  const earlier = useMemo<EarlierShot[]>(() => {
    const shots: EarlierShot[] = [];
    for (const ev of screenshotHistory(journal, node.id, slot.platform, slot.format ?? undefined)) {
      if (ev.type !== "screenshot.recorded" || ev.form !== "url") continue;
      const url = ev.url;
      if (typeof url !== "string" || url === current) continue;
      const by = ev.source === "ci" ? "CI" : "By hand";
      const commit = typeof ev.commit === "string" ? ` · ${ev.commit.slice(0, 7)}` : "";
      shots.push({ id: ev.id, url, label: `${by} · ${formatShotDate(ev.ts) ?? "unknown date"}${commit}` });
    }
    return shots.reverse();
  }, [journal, node.id, slot, current]);

  if (earlier.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <span className={FIELD_LABEL_CLASS}>Earlier shots</span>
      <div className="flex gap-1.5 overflow-x-auto">
        {earlier.map((shot) => (
          <a key={shot.id} href={shot.url} target="_blank" rel="noreferrer" title={shot.label}>
            <img src={shot.url} alt={shot.label} className="h-12 w-auto rounded border border-border object-contain" />
          </a>
        ))}
      </div>
    </div>
  );
}
