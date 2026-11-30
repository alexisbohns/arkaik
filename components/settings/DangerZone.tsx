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
 * The one place on the settings surfaces that keeps a colour. Expressive is
 * Ember behind a hazard strip; Calm is the Fence.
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
  // Both looks are rendered and app/m3/settings.css shows one: the look is set
  // before first paint, so the wrong one never flashes in.
  return (
    <>
      <EmberDanger subject={subject} deleting={deleting} disabled={disabled} requestDelete={requestDelete} />
      <FenceDanger subject={subject} deleting={deleting} disabled={disabled} requestDelete={requestDelete} />
    </>
  );
}

type DangerProps = { subject: string; deleting: boolean; disabled: boolean; requestDelete: () => void };

/** Expressive: a burst, one sentence, the single filled button, behind a hazard strip. */
function EmberDanger({ subject, deleting, disabled, requestDelete }: DangerProps) {
  return (
    <div className={cn("st-danger st-danger--ember st-ember", ST_FONT)} data-st-hue="red" data-st-look="expressive">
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

/** Calm: the hazard edge, the sentence at reading size, an outlined button at the far end. */
function FenceDanger({ subject, deleting, disabled, requestDelete }: DangerProps) {
  return (
    <div className={cn("st-danger st-danger--fence", ST_FONT)} data-st-hue="red" data-st-look="calm">
      <div className="st-danger-text">
        <p className="st-danger-kicker">Cannot be undone from here</p>
        <p className="st-danger-copy">{deleteCopy(subject)}</p>
      </div>
      <button type="button" className="st-btn st-btn--outline-error" disabled={disabled} onClick={requestDelete}>
        {deleting ? "Deleting…" : "Delete project"}
      </button>
    </div>
  );
}
