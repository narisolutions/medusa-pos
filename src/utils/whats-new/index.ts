import type { SupportedLocale } from "@/i18n";
import type { Note, WhatsNew } from "@/i18n/whats-new";

export type Release = WhatsNew[string] & { version: string };

/** [0, 11, 0] for "0.11.0" and for its enterprise rebuild "0.11.0-1"; null for anything else, e.g. "dev". */
const parseVersion = (version: string | null | undefined): number[] | null =>
  /^(\d+)\.(\d+)\.(\d+)(?:-|$)/.exec(version ?? "")?.slice(1).map(Number) ?? null;

const compare = (a: number[], b: number[]): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The releases with notes up to the till's own version, newest first. */
export function releasesUpTo(notes: WhatsNew, current: string | undefined): Release[] {
  const own = parseVersion(current);
  if (!own) return [];
  return Object.entries(notes)
    .flatMap(([version, texts]) => {
      const parsed = parseVersion(version);
      return parsed && compare(parsed, own) <= 0 ? [{ parsed, release: { version, ...texts } }] : [];
    })
    .sort((a, b) => compare(b.parsed, a.parsed))
    .map(({ release }) => release);
}

/** Whether the newest notes are newer than those last opened on this till. */
export function hasUnreadNotes(releases: Release[], seen: string | null): boolean {
  const newest = parseVersion(releases[0]?.version);
  if (!newest) return false;
  const last = parseVersion(seen);
  return !last || compare(newest, last) > 0;
}

/** The release's notes in the till's language, or in English when it has none. */
export const notesFor = (release: Release, locale: string): Note[] =>
  release[locale as SupportedLocale] ?? release.en;
