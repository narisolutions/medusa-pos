import { beforeEach, expect, it, vi } from "vitest";
import { useProductPicker } from "@/components/base/product-picker/hooks";
import { runHook } from "../../../run-hook";

const mocks = vi.hoisted(() => ({
  fetchProductByBarcode: vi.fn(),
  playSound: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  wedge: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/utils/sounds", () => ({ playSound: mocks.playSound }));
vi.mock("@/utils/pos/barcode", () => ({ fetchProductByBarcode: mocks.fetchProductByBarcode }));
vi.mock("@/context/sales-channel", () => ({
  useSalesChannel: (select: (s: unknown) => unknown) => select({ salesChannelId: "sc_1", setNeedsWarning: vi.fn() }),
}));
vi.mock("@/hooks/barcode/useWedgeScanner", () => ({ useWedgeScanner: mocks.wedge }));
vi.mock("@/hooks/barcode/useSerialScanner", () => ({ useSerialScanner: vi.fn() }));
vi.mock("@/hooks/barcode/useScannerPreferences", () => ({ useScannerPreferences: () => ({}) }));

beforeEach(() => vi.clearAllMocks());

it("refuses a second scan out loud while the first is still being looked up", async () => {
  let found: (variant: unknown) => void = () => {};
  mocks.fetchProductByBarcode.mockReturnValueOnce(new Promise((resolve) => (found = resolve)));
  const onSelect = vi.fn(() => ({ success: true }));
  runHook(() => useProductPicker({ onSelect }));
  const { onScan, enabled } = mocks.wedge.mock.calls[0][0];

  // Listening throughout: a scanner that is switched off can refuse nothing.
  expect(enabled ?? true).toBe(true);
  const first = onScan("111");
  await onScan("222");

  expect(mocks.fetchProductByBarcode).toHaveBeenCalledTimes(1);
  expect(mocks.playSound).toHaveBeenCalledWith("scanError");
  expect(mocks.toast.error).toHaveBeenCalledTimes(1);

  found({ id: "v1" });
  await first;
  expect(onSelect).toHaveBeenCalledTimes(1);

  mocks.fetchProductByBarcode.mockResolvedValueOnce({ id: "v2" });
  await onScan("222");
  expect(onSelect).toHaveBeenCalledTimes(2);
});
