"use client";

import type { ReactNode } from "react";

import { PageSurface } from "@/components/layout/PageSurface";
import { allEntries, anchorId, type SettingsEntry, type SettingsModel } from "@/components/settings/settings-model";
import { cn } from "@/lib/utils";

/**
 * An entry's heading + explanation (the `entry-head` slot). `level` is the
 * outline level the frame puts it at: 2 when entries sit straight under the
 * page, 3 when the frame titles groups itself.
 */
export function EntryHead({ entry, level = 2 }: { entry: SettingsEntry; level?: 2 | 3 }) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div data-settings-head={entry.id} className="flex flex-col gap-1">
      <H className={cn("text-lg font-semibold", entry.tone === "danger" && "text-destructive")}>{entry.label}</H>
      <p className="text-sm text-muted-foreground">{entry.description}</p>
    </div>
  );
}

/** The notice a hosted-only entry shows for a browser-held project (the `unavailable` slot). */
export function UnavailableNotice({ reason }: { reason: string }) {
  return (
    <p data-settings-unavailable="" className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
      {reason}
    </p>
  );
}

/** One entry: its heading, then its body, carrying the hooks every skin keys on. */
export function EntryView({
  entry,
  level = 2,
  hideHead = false,
  className,
}: {
  entry: SettingsEntry;
  level?: 2 | 3;
  /** A frame that already titles this entry (a single-entry group under its own heading) can drop the head. */
  hideHead?: boolean;
  className?: string;
}) {
  return (
    <section
      id={anchorId(entry.id)}
      data-settings-entry={entry.id}
      data-settings-tone={entry.tone}
      data-settings-unavailable-entry={entry.unavailable ? "" : undefined}
      className={cn("flex scroll-mt-6 flex-col gap-3", className)}
    >
      {hideHead ? null : <EntryHead entry={entry} level={level} />}
      <div data-settings-body={entry.id}>{entry.body}</div>
    </section>
  );
}

/**
 * The settings surface, for a project or for the reader's account: the `frame`
 * slot. The base is the shipped layout — one long column, every entry stacked.
 */
export function SettingsFrame({ model }: { model: SettingsModel }) {
  const context = model.scope;
  let base: ReactNode;
  if (context === "project") {
    base = (
      <PageSurface maxWidth="max-w-3xl" contentClassName="flex flex-col gap-10">
        {allEntries(model).map((entry) => (
          <EntryView key={entry.id} entry={entry} />
        ))}
      </PageSurface>
    );
  } else {
    base = (
      <main data-settings-scroll="" className="mx-auto flex w-full max-w-3xl flex-col gap-10 px-6 py-10">
        <header className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">{model.title}</h1>
          <p className="text-sm text-muted-foreground">{model.subject}</p>
        </header>
        {allEntries(model).map((entry) => (
          <EntryView key={entry.id} entry={entry} />
        ))}
      </main>
    );
  }
  return (
    <div data-settings-frame={context} className="contents">
      {base}
    </div>
  );
}
