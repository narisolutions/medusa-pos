import { describe, expect, it } from "vitest";
import type { WhatsNew } from "@/i18n/whats-new";
import { hasUnreadNotes, notesFor, releasesUpTo } from "@/utils/whats-new";

const release = (name: string) => ({ en: [{ title: name, text: "English" }] });
const notes: WhatsNew = { "0.9.0": release("nine"), "0.11.0": release("eleven"), "0.10.0": release("ten") };

const versions = (current: string) => releasesUpTo(notes, current).map((r) => r.version);
const dot = (current: string, seen: string | null) => hasUnreadNotes(releasesUpTo(notes, current), seen);

describe("which notes a till lists", () => {
  it("lists every version up to its own, newest first", () => {
    expect(versions("0.11.0")).toEqual(["0.11.0", "0.10.0", "0.9.0"]);
  });

  it("keeps notes of a later version back", () => {
    expect(versions("0.10.2")).toEqual(["0.10.0", "0.9.0"]);
  });

  it("reads an enterprise rebuild as the version it was built from", () => {
    expect(versions("0.11.0-1")).toEqual(["0.11.0", "0.10.0", "0.9.0"]);
  });

  it("lists nothing when the version is unknown", () => {
    expect(versions("dev")).toEqual([]);
    expect(releasesUpTo(notes, undefined)).toEqual([]);
  });
});

describe("the dot", () => {
  it("shows for notes not opened on this till, until they are", () => {
    expect(dot("0.11.0", null)).toBe(true);
    expect(dot("0.11.0", "0.10.0")).toBe(true);
    expect(dot("0.11.0", "0.11.0")).toBe(false);
  });

  it("stays away for a version without notes", () => {
    expect(dot("0.11.1", "0.11.0")).toBe(false);
  });

  it("shows notes of a version the till skipped", () => {
    expect(dot("0.11.1", "0.10.0")).toBe(true);
  });

  it("knows that 0.10 is newer than 0.9", () => {
    expect(dot("0.10.0", "0.9.0")).toBe(true);
    expect(dot("0.9.0", "0.10.0")).toBe(false);
  });

  it("doesn't come back for an enterprise rebuild", () => {
    expect(dot("0.11.0-2", "0.11.0")).toBe(false);
  });

  it("shows when what was saved can't be read, and never without notes", () => {
    expect(dot("0.11.0", "broken")).toBe(true);
    expect(dot("dev", null)).toBe(false);
    expect(hasUnreadNotes([], null)).toBe(false);
  });
});

describe("the language of the notes", () => {
  const [english] = releasesUpTo(notes, "0.11.0");

  it.each(["en", "ka", "de", "es", "fr", "pl", "sv"])("is English in %s when there is nothing else", (locale) => {
    expect(notesFor(english, locale)).toEqual([{ title: "eleven", text: "English" }]);
  });

  it("is the till's own once a release has it", () => {
    const translated: WhatsNew = { "0.11.0": { ...release("eleven"), de: [{ title: "elf", text: "Deutsch" }] } };
    const [newest] = releasesUpTo(translated, "0.11.0");
    expect(notesFor(newest, "de")[0].text).toBe("Deutsch");
    expect(notesFor(newest, "ka")[0].text).toBe("English");
  });
});
