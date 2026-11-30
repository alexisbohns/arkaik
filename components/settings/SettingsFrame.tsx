"use client";

import type { MouseEvent } from "react";
import Link from "next/link";
import { ArrowLeftIcon, ArrowUpRightIcon, LockKeyholeIcon } from "lucide-react";

import { ST_FONT, StMark, soleEntryOf } from "@/components/settings/settings-kit";
import { anchorId, type SettingsEntry, type SettingsGroup, type SettingsModel } from "@/components/settings/settings-model";
import { cn } from "@/lib/utils";

/**
 * The settings surface, for a project or for the reader's account. Its look
 * lives in app/m3/settings.css and follows the panel look (`data-panel-look`):
 * Expressive by default, Calm on request — one markup, two readings.
 *
 * A rail of groups beside the one group in focus. No card wraps the two and no
 * page header sits above them: a group is a banner segment (its title, its
 * explanation) followed by one segment per entry, joined by small inner
 * corners. Tonal throughout; the danger zone alone keeps a colour.
 */

/**
 * An entry's heading + explanation, flush with the content: a small tonal icon
 * chip beside the title, the explanation in full beneath — never folded.
 */
export function EntryHead({ entry, level = 3 }: { entry: SettingsEntry; level?: 2 | 3 }) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div data-settings-head={entry.id} className={cn("st-flush", ST_FONT)} data-tone={entry.tone}>
      <div className="st-flush-row">
        <span className="st-flush-icon" aria-hidden="true">
          <entry.icon />
        </span>
        <H className="st-flush-title">{entry.label}</H>
      </div>
      <p className="st-flush-text">{entry.description}</p>
    </div>
  );
}

/** The notice a hosted-only entry shows for a browser-held project: an honest gap, open on purpose. */
export function UnavailableNotice({ id, reason }: { id: string; reason: string }) {
  return (
    <div data-settings-unavailable="" className="st-gap" data-st-hue="tonal" role="note">
      <StMark id={id} icon={LockKeyholeIcon} size="m" shape="clover4" />
      <div className="st-gap-text">
        <p className="st-gap-kicker">Not in this browser</p>
        <p className="st-gap-reason">{reason}</p>
      </div>
    </div>
  );
}

/** One entry: its heading, then its body, carrying the hooks the stylesheet keys on. */
export function EntryView({
  entry,
  level = 3,
  hideHead = false,
}: {
  entry: SettingsEntry;
  level?: 2 | 3;
  /** The banner already titles a group of one, so its entry drops the head. */
  hideHead?: boolean;
}) {
  return (
    <section
      id={anchorId(entry.id)}
      data-settings-entry={entry.id}
      data-settings-tone={entry.tone}
      data-settings-unavailable-entry={entry.unavailable ? "" : undefined}
      className="flex scroll-mt-6 flex-col gap-3"
    >
      {hideHead ? null : <EntryHead entry={entry} level={level} />}
      <div data-settings-body={entry.id}>{entry.body}</div>
    </section>
  );
}

/** One group: a banner segment, then a segment per entry. */
function GroupView({ group }: { group: SettingsGroup }) {
  const sole = soleEntryOf(group);
  return (
    <section className="st-band" data-st-band={group.id} data-tone={group.tone} aria-labelledby={`st-banner-${group.id}`}>
      <header className="st-seg st-banner">
        <StMark id={group.id} icon={group.icon} size="m" />
        <div className="st-banner-text">
          <h2 id={`st-banner-${group.id}`} className="st-banner-title">
            {group.label}
          </h2>
          {/* A group of one entry: its explanation is the lede, said once. */}
          <p className="st-banner-lede">{sole && sole.tone !== "danger" ? sole.description : group.blurb}</p>
        </div>
      </header>
      {group.entries.map((entry) => (
        <div key={entry.id} className="st-seg st-block" data-st-tone={entry.tone}>
          <EntryView entry={entry} hideHead={sole?.id === entry.id} />
        </div>
      ))}
    </section>
  );
}

/** A real link that, on a plain click, moves the group instead of the page. */
function groupLink(model: SettingsModel, group: SettingsGroup) {
  return {
    href: `?section=${encodeURIComponent(group.id)}`,
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      model.selectGroup(group.id);
    },
  };
}

export function SettingsFrame({ model }: { model: SettingsModel }) {
  const group = model.groups.find((g) => g.id === model.activeGroupId) ?? model.groups[0];
  const account = model.scope === "account";
  const body = (
    <div className="st-rail-layout st-layout">
      <nav className="st-rail" aria-label={`${model.title} sections`}>
        {model.groups.map((g) => (
          <a key={g.id} className="st-rail-item" data-tone={g.tone} aria-current={g.id === group?.id ? "page" : undefined} {...groupLink(model, g)}>
            <span className="st-ind">
              <g.icon aria-hidden="true" />
            </span>
            <span className="st-rail-label">{g.label}</span>
          </a>
        ))}
        {account ? null : (
          <Link href={model.crossLink.href} className="st-rail-cross" title={model.crossLink.hint}>
            <ArrowUpRightIcon aria-hidden="true" />
            <span>{model.crossLink.label}</span>
            <span className="st-sr">{`: ${model.crossLink.hint}`}</span>
          </Link>
        )}
      </nav>
      {group ? (
        <div className="st-stage" key={group.id}>
          <GroupView group={group} />
        </div>
      ) : null}
    </div>
  );

  return (
    // `contents`: the project cell keys on this hook as its direct child (it goes transparent around the segments).
    <div data-settings-frame={model.scope} className="contents">
      {account ? (
        <div className={cn("st-root st-page", ST_FONT)} data-st-context="account">
          <header className="st-bar">
            {model.chrome ? (
              <Link href={model.chrome.back.href} className="st-back">
                <ArrowLeftIcon aria-hidden="true" />
                <span>{model.chrome.back.label}</span>
              </Link>
            ) : (
              <span />
            )}
            <h1 className="st-bar-title">{model.title}</h1>
            <div className="st-bar-actions">{model.chrome?.actions}</div>
          </header>
          <main data-settings-scroll="" className="st-col">
            {body}
          </main>
        </div>
      ) : (
        <div data-settings-scroll="" className={cn("st-root st-scroll", ST_FONT)} data-st-context="project">
          <div className="st-col">{body}</div>
        </div>
      )}
    </div>
  );
}
