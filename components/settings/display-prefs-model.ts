"use client";

import { HeadingIcon, LayoutGridIcon, ListIcon, PanelsTopLeftIcon, SparklesIcon, TextIcon, type LucideIcon } from "lucide-react";

import { useDisplayPreferences } from "@/lib/hooks/useDisplayPreferences";
import { setPanelPreferences, usePanelPreferences } from "@/lib/hooks/usePanelPreferences";

/**
 * Display preferences as data. Two kinds, and the difference is a fact the UI
 * must say: `browser` preferences apply to EVERY project in this browser (they
 * belong on the reader's own settings), `project` ones only to this project.
 * Both live in this browser only — nothing to save, nothing exported.
 */
export interface PrefOption {
  id: string;
  label: string;
  icon: LucideIcon;
}

export interface PrefRow {
  /** `panel-look` | `panel-groups` | `acceptance-display` */
  id: string;
  label: string;
  description: string;
  /** The SegmentedControl's accessible name. */
  ariaLabel: string;
  scope: "browser" | "project";
  options: PrefOption[];
  value: string;
  onChange: (id: string) => void;
}

export interface DisplayPrefsModel {
  rows: PrefRow[];
}

export function useDisplayPrefsModel(opts: { projectId?: string; include: "browser" | "project" | "all" }): DisplayPrefsModel {
  const [preferences, update] = useDisplayPreferences(opts.projectId ?? "__none__");
  const panels = usePanelPreferences();
  const rows: PrefRow[] = [
    {
      id: "panel-look",
      label: "Panels",
      description:
        "Expressive gives each record a hero title, its status as a lifecycle track and its species as a seal. Calm keeps to text: a quiet header line, a status chip, a Gherkin that reads as steps.",
      ariaLabel: "Panel look",
      scope: "browser",
      options: [
        { id: "expressive", label: "Expressive", icon: SparklesIcon },
        { id: "calm", label: "Calm", icon: TextIcon },
      ],
      value: panels.look,
      onChange: (look) => setPanelPreferences({ look: look as typeof panels.look }),
    },
    {
      id: "panel-groups",
      label: "Panel sections",
      description:
        "Headlines set a panel’s Platforms, Relations and History apart with space alone. Cards lift each one onto its own surface.",
      ariaLabel: "Panel sections",
      scope: "browser",
      options: [
        { id: "headlines", label: "Headlines", icon: HeadingIcon },
        { id: "cards", label: "Cards", icon: PanelsTopLeftIcon },
      ],
      value: panels.groups,
      onChange: (groups) => setPanelPreferences({ groups: groups as typeof panels.groups }),
    },
    {
      id: "acceptance-display",
      label: "Acceptances in a panel",
      description:
        "Rows fit the whole list on screen and fold each acceptance’s platforms into one strip of status-coloured icons. Cards give every platform its own labelled line.",
      ariaLabel: "Acceptance display",
      scope: "project",
      options: [
        { id: "rows", label: "Rows", icon: ListIcon },
        { id: "cards", label: "Cards", icon: LayoutGridIcon },
      ],
      value: preferences.acceptanceDisplay,
      onChange: (next) => update({ acceptanceDisplay: next as typeof preferences.acceptanceDisplay }),
    },
  ];
  return { rows: opts.include === "all" ? rows : rows.filter((r) => r.scope === opts.include) };
}
