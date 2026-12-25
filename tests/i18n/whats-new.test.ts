import { expect, it } from "vitest";
import whatsNew from "@/i18n/whats-new";

const releases = Object.entries(whatsNew);

it("has notes for 0.11.0", () => {
  expect(whatsNew["0.11.0"]?.en.length).toBeGreaterThan(0);
});

it.each(releases)("%s is a release version with the same notes in both languages", (version, { en, ka }) => {
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(en.length).toBeGreaterThan(0);
  expect(ka).toHaveLength(en.length);
  for (const { title, text } of [...en, ...ka]) {
    expect(title.trim()).not.toBe("");
    expect(text.trim()).not.toBe("");
  }
  for (const { title, text } of ka) expect(title + text).toMatch(/[ა-ჰ]/);
});
