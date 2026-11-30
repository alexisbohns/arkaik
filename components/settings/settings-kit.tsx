"use client";

/**
 * The settings surfaces' shared pieces: the expressive mark, the copy beat and
 * the rule for a group of one. Classes start with `st-`; the look lives in
 * app/m3/settings.css.
 *
 * Tonal everywhere, colour on the danger zone only: a mark is `data-st-hue`
 * "red" there and "tonal" anywhere else.
 */
import { useEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";

import { ExpressiveShape, type ExpressiveShapeName } from "@/components/arkademy/ExpressiveShape";
import type { SettingsEntry, SettingsGroup } from "@/components/settings/settings-model";
import { dynaPuff } from "@/lib/font-display";

/** Carries `--font-display` (DynaPuff) onto a subtree; the settings pages do not load it themselves. */
export const ST_FONT = dynaPuff.variable;

export type StHue = "tonal" | "red";

export const hueOf = (id: string): StHue => (id === "danger" ? "red" : "tonal");

/** One shape per group and entry, so a group reads the same in the rail, its banner and its marks. */
const SHAPE_OF: Record<string, ExpressiveShapeName> = {
  access: "cookie12",
  share: "cookie12",
  integrations: "clover4",
  repos: "clover4",
  federation: "flower",
  product: "flower",
  products: "flower",
  positioning: "cookie9",
  display: "sunny",
  appearance: "flower",
  danger: "sunny",
  account: "cookie9",
  identity: "cookie9",
  tokens: "clover4",
};

export const shapeOf = (id: string): ExpressiveShapeName => SHAPE_OF[id] ?? "cookie12";

/** An expressive shape in the group's tint, the icon laid over it in the group's ink. */
export function StMark({
  id,
  icon: Icon,
  size = "m",
  shape,
}: {
  id: string;
  icon: LucideIcon;
  size?: "xs" | "s" | "m" | "l" | "xl";
  shape?: ExpressiveShapeName;
}) {
  return (
    <span className="st-mark" data-size={size} data-st-hue={hueOf(id)} aria-hidden="true">
      <ExpressiveShape shape={shape ?? shapeOf(id)} className="st-mark-shape" />
      <Icon className="st-mark-icon" />
    </span>
  );
}

/** Copy to clipboard, with a "copied" beat that lets go by itself. */
export function useStCopy(value: string) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () => {
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2400);
      })
      .catch(() => undefined);
  };
  return { copied, copy };
}

const norm = (s: string) => s.trim().toLowerCase();

/** A group of one entry that only repeats the group's title: the banner titles it and says its explanation. */
export function soleEntryOf(group: SettingsGroup): SettingsEntry | null {
  if (group.entries.length !== 1) return null;
  const e = group.entries[0];
  const a = norm(group.label);
  const b = norm(e.label);
  return a.startsWith(b) || b.startsWith(a) ? e : null;
}
