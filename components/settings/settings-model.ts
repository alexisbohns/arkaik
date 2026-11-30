/**
 * The settings MODEL — what a settings surface (a project's, or the reader's
 * own) is made of, as data. Frames render it; they never decide what is in it.
 *
 * Every rule about WHICH entries show (hosted-only, owner-only, the seed
 * cannot be deleted, tokens need auth) is decided by the page that builds the
 * model. A frame receives the result and only chooses how to lay it out and
 * navigate it.
 */
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export type SettingsScope = "project" | "account";

export interface SettingsEntry {
  /** Stable kebab id: `share`, `repos`, `federation`, `products`, `positioning`, `display`, `danger`, `identity`, `appearance`, `tokens`. */
  id: string;
  /** The heading, e.g. "Linked repositories". */
  label: string;
  icon: LucideIcon;
  /** The explanatory paragraph under the heading (already interpolates the project title). */
  description: ReactNode;
  /** A 2–5 word gist for compact navigation ("Who can read it"). */
  gist: string;
  /** The live panel to PLACE (it fetches and autosaves itself). Never rebuild it. */
  body: ReactNode;
  /**
   * Set when this entry cannot be configured here (a browser-held project has
   * no account to hang it off). `body` is then the notice; `reason` is the same
   * sentence as plain text, for a variant that wants to render it differently.
   */
  unavailable?: { reason: string };
  /** Destructive entries (the Danger zone). */
  tone?: "danger";
}

export interface SettingsGroup {
  /** Stable kebab id: `access`, `integrations`, `product`, `display`, `danger`, `account`, `appearance`, `tokens`. */
  id: string;
  label: string;
  icon: LucideIcon;
  /** One line describing the group, for overview/tab surfaces. */
  blurb: string;
  entries: SettingsEntry[];
  tone?: "danger";
}

export interface SettingsModel {
  scope: SettingsScope;
  /** The page heading: "Settings" for a project, "Your settings" for the account. */
  title: string;
  /** Whose settings: the project title, or the signed-in account's name. */
  subject: string;
  /** Only the groups that have at least one entry for this reader. */
  groups: SettingsGroup[];
  /** The group the URL asked for (`?section=<group id>`), else the first. */
  activeGroupId: string;
  /** Moves to a group (writes `?section=`, replace — no history spam). A one-page frame may ignore it and scroll instead. */
  selectGroup: (groupId: string) => void;
  /** The other settings surface: project → "Your settings" (/settings), account → back to projects. */
  crossLink: { href: string; label: string; hint: string };
  /** The account surface has no app chrome of its own: a back link + the account menu, to place in a top bar. */
  chrome?: { back: { href: string; label: string }; actions: ReactNode };
}

/** Every entry of the model, in order. */
export function allEntries(model: SettingsModel): SettingsEntry[] {
  return model.groups.flatMap((g) => g.entries);
}

/** The DOM id a frame gives an entry, so `#<anchorId>` deep links and scrollspy agree. */
export function anchorId(entryOrGroupId: string): string {
  return `settings-${entryOrGroupId}`;
}
