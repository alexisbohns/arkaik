"use client";

import { SegmentedControl } from "@/components/ui/segmented-control";
import { useDisplayPrefsModel } from "@/components/settings/display-prefs-model";

/**
 * How this reader wants things drawn — the settings that change a display
 * without changing a fact.
 *
 * Kept apart from Products and Federation, and worded apart too: everything
 * else there edits the project, and a reader who changes something here
 * changes only what *they* see. The preferences live in this browser, so there
 * is nothing to save and nothing to export — which is why this panel has no
 * buttons and no dirty state.
 *
 * `include` splits the browser-wide rows (the reader's own settings) from the
 * per-project one (this project's settings).
 */
export function DisplayPreferencesPanel({ projectId, include = "all" }: { projectId?: string; include?: "browser" | "project" | "all" }) {
  const model = useDisplayPrefsModel({ projectId, include });

  return (
    <div data-settings-prefs="" className="flex flex-col gap-3 rounded-lg border p-4">
      {model.rows.map((row) => (
        <div key={row.id} data-settings-pref={row.id} className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-medium">{row.label}</p>
            <p className="text-sm text-muted-foreground">
              {row.description}
              {row.scope === "browser" ? " Applies to every project in this browser." : null}
            </p>
          </div>
          <SegmentedControl
            className="shrink-0 self-start"
            ariaLabel={row.ariaLabel}
            options={row.options}
            value={row.value}
            onChange={row.onChange}
          />
        </div>
      ))}
    </div>
  );
}
