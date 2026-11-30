"use client";

import { Trash2Icon } from "lucide-react";

import { ExpressiveShape } from "@/components/arkademy/ExpressiveShape";
import { ST_FONT } from "@/components/settings/settings-kit";
import { cn } from "@/lib/utils";

const deleteCopy = (subject: string) => `${subject} disappears from your projects, along with its nodes, edges and history.`;

/**
 * Deleting the project. It only ever OPENS the shipped confirmation dialog —
 * the page owns the dialog and the archive call.
 *
 * The one place on the settings surfaces that keeps a colour: a burst, one
 * sentence, the single filled button, behind a hazard strip.
 */
export function DangerZone({
  subject,
  deleting,
  disabled,
  requestDelete,
}: {
  subject: string;
  deleting: boolean;
  disabled: boolean;
  requestDelete: () => void;
}) {
  return (
    <div className={cn("st-danger st-danger--ember st-ember", ST_FONT)} data-st-hue="red">
      <span className="st-danger-burst" aria-hidden="true">
        <ExpressiveShape shape="sunny" className="st-danger-shape" />
        <Trash2Icon className="st-danger-icon" />
      </span>
      <div className="st-danger-text">
        <p className="st-danger-kicker">Cannot be undone from here</p>
        <p className="st-danger-title">Delete this project</p>
        <p className="st-danger-copy">{deleteCopy(subject)}</p>
      </div>
      <button type="button" className="st-btn st-btn--error st-btn--l" disabled={disabled} onClick={requestDelete}>
        <Trash2Icon aria-hidden="true" />
        <span>{deleting ? "Deleting…" : "Delete project"}</span>
      </button>
    </div>
  );
}
