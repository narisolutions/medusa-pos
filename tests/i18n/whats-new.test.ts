import { expect, it } from "vitest";
import whatsNew from "@/i18n/whats-new";

const releases = Object.entries(whatsNew);

it("has notes for 0.11.0", () => {
  expect(whatsNew["0.11.0"]?.en.length).toBeGreaterThan(0);
});

it.each(releases)("%s is a release version with the same notes in every language it has", (version, languages) => {
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(languages.en.length).toBeGreaterThan(0);
  for (const notes of Object.values(languages)) {
    expect(notes).toHaveLength(languages.en.length);
    for (const { title, text } of notes) {
      expect(title.trim()).not.toBe("");
      expect(text.trim()).not.toBe("");
    }
  }
});
