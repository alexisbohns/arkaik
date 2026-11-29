"use client";

import { Button } from "@/components/ui/button";

/**
 * Deleting the project (the `danger` slot). It only ever OPENS the shipped
 * confirmation dialog — the page owns the dialog and the archive call.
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
    <div className="flex flex-col gap-3 rounded-lg border border-destructive/40 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-medium">Delete this project</p>
        <p className="text-sm text-muted-foreground">
          {`${subject} disappears from your projects, along with its nodes, edges and history.`}
        </p>
      </div>
      <Button variant="destructive" className="shrink-0 cursor-pointer" disabled={disabled} onClick={requestDelete}>
        {deleting ? "Deleting…" : "Delete project"}
      </Button>
    </div>
  );
}
