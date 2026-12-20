"use client";

import { useEffect, useRef } from "react";
import { CircleCheckIcon, CircleDashedIcon, LayersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { wallSlotIcons } from "@/components/graph/nodes/node-styles";
import { cn } from "@/lib/utils";
import { noGapsLine, wallHasFormats, wallSlotLabel, type Wall, type WallLens } from "@/lib/utils/screen-wall";

export interface ScreensBarProps {
  /** Its `slots` are the lens options, in order. */
  wall: Wall;
  lens: WallLens;
  onLensChange: (lens: WallLens) => void;
  /** Read by a visually hidden `aria-live="polite"` line ("Showing iOS. 4 gaps."). */
  announcement: string;
  gapsOnly: boolean;
  /** `gapCount(wall, lens)`: distinct (view, lens slot) pairs live with a stale shot or none. */
  gapCount: number;
  onGapsOnlyChange: (next: boolean) => void;
}

const SIDE_BY_SIDE: SegmentedControlOption<WallLens> = { id: "side", label: "Side by side", icon: LayersIcon };

/**
 * The canvas width below which the bar drops its labels, one per width of
 * lens, each with the classes that do it (Tailwind needs the literals).
 *
 * The needed width is the bar's own — 12px of padding, an 8px gap, 50px an
 * option plus its label (12px more on the chosen one, 3px between two), and
 * the gaps switch at about 160px with a three-digit count — plus the 24px
 * gutters. In Inclusive Sans at 14px, the widest lens of each kind:
 *
 * - `plain`: platforms only, the bar as it was before web had formats.
 * - `formats`: "Web · Mobile · Desktop · Side by side", about 630px.
 * - `mixed`: "Web · Web mobile · Web desktop · iOS · Android · Side by side",
 *   about 875px.
 *
 * Each leaves room above that for the medium weight and a pressed option's
 * wider padding. With formats the lens can also hold six options, so below the
 * breakpoint its icons share the width with no padding of their own.
 */
const BAR_WIDTHS = {
  plain: {
    bar: "@max-[33rem]:w-full",
    lens: "@max-[33rem]:flex @max-[33rem]:min-w-0 @max-[33rem]:flex-1 @max-[33rem]:[&>button]:flex-1 @max-[33rem]:[&>button]:justify-center @max-[33rem]:[&>button>span]:hidden!",
    gaps: "",
    gapsWord: "@max-[33rem]:hidden",
  },
  formats: {
    bar: "@max-[42rem]:w-full",
    lens: "@max-[42rem]:flex @max-[42rem]:min-w-0 @max-[42rem]:flex-1 @max-[42rem]:[&>button]:min-w-0 @max-[42rem]:[&>button]:flex-1 @max-[42rem]:[&>button]:justify-center @max-[42rem]:[&>button]:px-0! @max-[42rem]:[&>button>span]:hidden!",
    gaps: "@max-[42rem]:px-2!",
    gapsWord: "@max-[42rem]:hidden",
  },
  mixed: {
    bar: "@max-[58rem]:w-full",
    lens: "@max-[58rem]:flex @max-[58rem]:min-w-0 @max-[58rem]:flex-1 @max-[58rem]:[&>button]:min-w-0 @max-[58rem]:[&>button]:flex-1 @max-[58rem]:[&>button]:justify-center @max-[58rem]:[&>button]:px-0! @max-[58rem]:[&>button>span]:hidden!",
    gaps: "@max-[58rem]:px-2!",
    gapsWord: "@max-[58rem]:hidden",
  },
} as const;

/**
 * The Screens map's one bar (spec § The bottom bar), at the bottom centre of
 * the canvas: the lens — one option per screenshot slot of the scope (a
 * platform, or one format of web), then "Side by side" — and the gaps switch
 * with its count. The lens is hidden when the scope has fewer than two slots
 * (the arity rule: with one there is nothing to choose); the gaps switch is
 * always there.
 *
 * A `bg-card` segment in the Toolbar skin. It answers to the canvas's own
 * width (the controller's `@container`), never the window's: a panel narrows
 * the canvas without narrowing the window. From the lens's breakpoint up
 * (`BAR_WIDTHS`: 33rem, wider once web shows by format) every label shows on
 * one line. Below it the bar spans the width, the lens options show their
 * icons only (each keeps its accessible name and gets a `title`) and the gaps
 * switch keeps its icon and count and drops its word — so nothing wraps or
 * overlaps down to a 280px canvas. The segmented control collapses its labels
 * by the viewport (`md`), and `components/ui/` is not edited by hand, so the
 * bar overrides that from outside: its label spans show or hide by the
 * container query instead. It never scrolls sideways: every
 * `.overflow-x-auto` traps the vertical wheel (app/globals.css).
 *
 * With gaps only on and nothing to fix on the lens, a status pill above the
 * bar says so ("No gaps on iOS") and nothing on the wall fades; the switch
 * stays on and shows 0.
 */
export function ScreensBar({
  wall,
  lens,
  onLensChange,
  announcement,
  gapsOnly,
  gapCount,
  onGapsOnlyChange,
}: ScreensBarProps) {
  const formats = wallHasFormats(wall);
  const widths = BAR_WIDTHS[!formats ? "plain" : wall.platforms.length > 1 ? "mixed" : "formats"];
  const lensOptions: SegmentedControlOption<WallLens>[] = [
    ...wall.slots.map((slot) => ({
      id: slot,
      label: wallSlotLabel(wall, slot),
      icon: wallSlotIcons(formats)[slot],
    })),
    SIDE_BY_SIDE,
  ];
  const gapsWord = `${gapCount} ${gapCount === 1 ? "gap" : "gaps"}`;

  // A lens option shown as its icon alone still says what it is on hover: the
  // shared control takes no per-option `title`, so the bar copies each
  // option's accessible name onto it once the buttons exist.
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const lensNames = lensOptions.map((option) => option.label).join("|");
  useEffect(() => {
    toolbarRef.current?.querySelectorAll<HTMLButtonElement>('[role="group"] > button').forEach((button) => {
      const name = button.getAttribute("aria-label");
      if (name) button.title = name;
    });
  }, [lensNames]);

  return (
    <>
      {/* Gaps only with nothing to fix fades nothing (the controller hands the
          canvas no fade): this says why, in the map's pill style, above the bar. */}
      {gapsOnly && gapCount === 0 && (
        <div
          role="status"
          data-no-gaps=""
          className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full bg-(--md-surface-container) px-3 py-1.5 text-xs shadow-(--m3-elev-1)"
        >
          <CircleCheckIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>{noGapsLine(wall, lens)}</span>
        </div>
      )}
      <div
        role="toolbar"
        aria-label="Screens display"
        ref={toolbarRef}
        // A floating M3 bar: no stroke, a full pill at elevation 2, its
        // controls (app/m3/controls.css, `role="toolbar"`) a step denser than
        // a page band's, 36px, so the bar stays as wide as it was.
        className={cn(
          "pointer-events-auto flex items-center gap-2 rounded-full bg-(--md-surface-container) p-1.5 whitespace-nowrap shadow-(--m3-elev-2) [--m3-ctl-h:2.25rem]",
          widths.bar,
        )}
      >
        {wall.slots.length >= 2 && (
          <SegmentedControl<WallLens>
            options={lensOptions}
            value={lens}
            onChange={onLensChange}
            ariaLabel={formats ? "Screen lens" : "Platform lens"}
            collapseLabels
            className={cn("[&>button>span]:inline!", widths.lens)}
          />
        )}
        <Button
          type="button"
          variant={gapsOnly ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={gapsOnly}
          aria-label={`Gaps only, ${gapsWord}`}
          title="Gaps only"
          onClick={() => onGapsOnlyChange(!gapsOnly)}
          className={cn("cursor-pointer", widths.gaps)}
        >
          <CircleDashedIcon aria-hidden />
          <span className={widths.gapsWord}>Gaps only</span>
          <span
            data-gap-count=""
            className={cn(
              "min-w-5 rounded-full px-1.5 text-center text-[11px] font-semibold tabular-nums",
              gapCount > 0 ? "bg-tone-amber/15 text-tone-amber" : "bg-(--md-surface-container-highest) text-(--md-on-surface-variant)",
            )}
          >
            {gapCount}
          </span>
        </Button>
        <span className="sr-only" aria-live="polite">
          {announcement}
        </span>
      </div>
    </>
  );
}
