"use client";

import { useId, useState } from "react";
import { ChevronDownIcon } from "lucide-react";

import { useDisplayPrefsModel, type PrefRow } from "@/components/settings/display-prefs-model";
import { PrefThumb } from "@/components/settings/PrefThumb";
import { ST_FONT } from "@/components/settings/settings-kit";
import { cn } from "@/lib/utils";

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
 * per-project one (this project's settings). Each row is a radio group of
 * option tiles, each tile a little picture of what it does (Expressive), or a
 * table row with a segmented choice (Calm).
 */
export function DisplayPreferencesPanel({ projectId, include = "all" }: { projectId?: string; include?: "browser" | "project" | "all" }) {
  const model = useDisplayPrefsModel({ projectId, include });
  // Both looks are rendered and app/m3/settings.css shows one: Expressive's
  // picture tiles, Calm's table rows. The look is set before first paint.
  return (
    <>
      <div data-settings-prefs="" data-st-look="expressive" className={cn("st-prefs st-prefs--tiles", ST_FONT)}>
        {model.rows.map((row) => (
          <PrefTiles key={row.id} row={row} />
        ))}
      </div>
      <div data-settings-prefs="" data-st-look="calm" className="st-calm-prefs st-calm-prefs-table">
        {model.rows.map((row) => (
          <div key={row.id} data-settings-pref={row.id} className="st-calm-pref">
            <div className="st-calm-pref-text">
              <p className="st-calm-pref-label">{row.label}</p>
              <span className="st-calm-tag" data-scope={row.scope}>
                {row.scope === "browser" ? "Every project, this browser" : "This project, this browser"}
              </span>
              <p className="st-calm-pref-desc st-calm-clamp">{row.description}</p>
            </div>
            <div role="radiogroup" aria-label={row.ariaLabel} className="st-calm-seg">
              {row.options.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={row.value === o.id}
                  onClick={() => row.onChange(o.id)}
                  className="st-calm-seg-opt"
                >
                  <o.icon aria-hidden />
                  <span>{o.label}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

const scopeNote = (row: PrefRow) => (row.scope === "browser" ? "Every project in this browser" : "This project only");

function PrefTiles({ row }: { row: PrefRow }) {
  const name = useId();
  const descId = useId();
  const labelId = useId();
  const [open, setOpen] = useState(false);
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      data-settings-pref={row.id}
      className="st-pref st-pref--tiles st-pref--thumbs"
      data-st-hue="tonal"
    >
      <div className="st-pref-legend">
        <span id={labelId} className="st-pref-label">
          {row.label}
        </span>
        <span className="st-chip st-chip--scope" data-scope={row.scope}>
          {scopeNote(row)}
        </span>
      </div>
      <div className="st-opts" role="radiogroup" aria-label={row.ariaLabel}>
        {row.options.map((opt) => {
          const on = opt.id === row.value;
          return (
            <label key={opt.id} className="st-opt" data-on={on ? "" : undefined}>
              <input type="radio" name={name} value={opt.id} checked={on} onChange={() => row.onChange(opt.id)} />
              <PrefThumb row={row.id} option={opt.id} />
              <span className="st-opt-label">
                <opt.icon aria-hidden="true" />
                <span>{opt.label}</span>
              </span>
            </label>
          );
        })}
      </div>
      <button
        type="button"
        className="st-link st-pref-toggle"
        aria-expanded={open}
        aria-controls={descId}
        onClick={() => setOpen((v) => !v)}
      >
        <span>What this changes</span>
        <ChevronDownIcon aria-hidden="true" />
      </button>
      {open ? (
        <p id={descId} className="st-pref-desc">
          {row.description}
        </p>
      ) : null}
    </div>
  );
}
