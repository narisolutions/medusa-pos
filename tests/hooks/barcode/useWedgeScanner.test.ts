import { beforeEach, expect, it, vi } from "vitest";
import { useWedgeScanner } from "@/hooks/barcode/useWedgeScanner";

// Effects run at once, so the hook's key listener can be driven without a DOM.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => void) => void effect(),
}));
vi.mock("@/utils/sounds", () => ({ playSound: vi.fn() }));

type KeyListener = (event: unknown) => void;
let listeners: Record<string, KeyListener>;
let clock = 0;
const onScan = vi.fn();

const press = (keys: string[], gap = 5) => {
  clock += 5_000;
  for (const key of keys) {
    clock += gap;
    listeners.keydown({ key, target: null, preventDefault: vi.fn(), stopPropagation: vi.fn() });
  }
};
const withShift = (code: string) => [...code].flatMap((key) => (/[A-Z:_]/.test(key) ? ["Shift", key] : [key]));

beforeEach(() => {
  vi.clearAllMocks();
  listeners = {};
  vi.stubGlobal("document", {
    addEventListener: (name: string, listener: KeyListener) => (listeners[name] = listener),
    removeEventListener: vi.fn(),
  });
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  useWedgeScanner({ onScan });
});

it.each(["4860000000017", "WINE-000123", "AB1234567", "ABCDEFGH", "https://a.example/X_1"])(
  "reads %s whole from a scanner that presses Shift for capitals",
  (code) => {
    press([...withShift(code), "Enter"]);
    expect(onScan).toHaveBeenCalledExactlyOnceWith(code);
  }
);

it.each(["WINE-000123", "ABCDEFGH"])("reads %s whole from a scanner that uses Caps Lock", (code) => {
  press(["CapsLock", ...code, "CapsLock", "Enter"]);
  expect(onScan).toHaveBeenCalledExactlyOnceWith(code);
});

it("still takes hand typing with capitals as typing", () => {
  press([...withShift("Saperavi Reserve"), "Enter"], 120);
  expect(onScan).not.toHaveBeenCalled();
});

it("still forgets the keys before an arrow or Backspace", () => {
  press([..."123456", "Backspace", ..."789", "Enter"]);
  expect(onScan).not.toHaveBeenCalled();
});
