import { describe, expect, it } from "vitest";
import { addNote, EMPTY_TENDER, exactTender, removeNote, typeTender, type Tender } from "@/utils/pos/payment/tender";
import { applyNumpadKey, type NumpadKey } from "@/utils/ui/numpad";

/** The numpad as the payment windows wire it. */
const press = (tender: Tender, ...keys: NumpadKey[]) =>
  keys.reduce(
    (now, key) => typeTender(now, applyNumpadKey(now.paid, key, { maxDecimals: 2, replace: now.isPrefilled })),
    tender
  );

describe("the cash numpad", () => {
  it("adds keys to an amount being typed", () => {
    expect(press(EMPTY_TENDER, "2", "0", ".", "5").paid).toBe("20.5");
  });

  it("types over the exact amount, then adds keys as usual", () => {
    expect(press(exactTender(49.98), "6").paid).toBe("6");
    expect(press(exactTender(49.98), "6", "0").paid).toBe("60");
  });

  it("types over counted notes and forgets them", () => {
    const counted = addNote(addNote(EMPTY_TENDER, 20), 20);
    expect(counted).toMatchObject({ paid: "40", billCounts: { 20: 2 } });
    expect(press(counted, "5", "0")).toEqual({ paid: "50", billCounts: {}, isPrefilled: false });
  });

  it("types over again after another note", () => {
    const typed = press(addNote(EMPTY_TENDER, 20), "5");
    expect(addNote(typed, 10).paid).toBe("15");
    expect(press(addNote(typed, 10), "7").paid).toBe("7");
  });

  it("starts from nothing after C", () => {
    expect(press(exactTender(49.98), "clear", "1", "2").paid).toBe("12");
  });
});

describe("notes", () => {
  it("keeps the count when more is typed after the amount on a keyboard", () => {
    expect(typeTender(addNote(EMPTY_TENDER, 20), "200")).toMatchObject({ paid: "200", billCounts: { 20: 1 } });
  });

  it("takes a note back, never below zero", () => {
    const two = addNote(addNote(EMPTY_TENDER, 5), 5);
    expect(removeNote(two, 5)).toMatchObject({ paid: "5", billCounts: { 5: 1 } });
    expect(removeNote(removeNote(two, 5), 5)).toMatchObject({ paid: "0", billCounts: {} });
    expect(removeNote(EMPTY_TENDER, 5)).toMatchObject({ paid: "0", billCounts: {} });
  });

  it("are forgotten for the exact amount and an emptied field", () => {
    const counted = addNote(EMPTY_TENDER, 20);
    expect(exactTender(12.3)).toEqual({ paid: "12.3", billCounts: {}, isPrefilled: true });
    expect(typeTender(counted, "").billCounts).toEqual({});
    expect(typeTender(counted, "0").billCounts).toEqual({});
  });
});
