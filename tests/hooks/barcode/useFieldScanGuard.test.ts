import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardEvent } from "react";
import { useFieldScanGuard } from "@/hooks/barcode/useFieldScanGuard";
import { runHook } from "../../run-hook";

const onChange = vi.fn();
const onScan = vi.fn();
const preventDefault = vi.fn();

/** Presses each key `gap` ms after the last, in a field that held `value`. */
const press = (keys: string[], gap: number, value = "") => {
  const onKeyDown = runHook(() => useFieldScanGuard({ value, onChange, onScan }));
  keys.forEach((key, i) => onKeyDown({ key, timeStamp: 1000 + i * gap, preventDefault } as unknown as KeyboardEvent));
};
const barcode = [..."4860000000017", "Enter"];

beforeEach(() => vi.clearAllMocks());

describe("a scan into the cash field", () => {
  it("puts back the amount that was there and reports the scan", () => {
    press(barcode, 8, "50");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("50");
    expect(onScan).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it("is recognised when the scanner holds Shift for capital letters", () => {
    press(["Shift", "W", "Shift", "N", "1", "2", "3", "4", "Enter"], 8);
    expect(onScan).toHaveBeenCalledTimes(1);
  });

  it("is recognised when the scanner uses Caps Lock instead", () => {
    press(["CapsLock", ..."WINE123", "CapsLock", "Enter"], 8, "50");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("50");
    expect(onScan).toHaveBeenCalledTimes(1);
  });
});

describe("an amount typed by hand", () => {
  it.each([
    ["at typing speed", [..."123456", "Enter"], 90],
    ["fast but short", [..."50.00", "Enter"], 10],
    ["corrected with Backspace", [..."1234", "Backspace", ..."56", "Enter"], 10],
    ["without Enter", [..."1234567"], 10],
  ])("is left alone %s", (_name, keys, gap) => {
    press(keys, gap);
    expect(onChange).not.toHaveBeenCalled();
    expect(onScan).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
