import { beforeEach, expect, it, vi } from "vitest";
import { useCloseRegister } from "@/components/register/close-register-dialog/hooks";
import { runHook } from "../../../run-hook";

const closeRegister = vi.hoisted(() => vi.fn(async () => null));
const sales = vi.hoisted(() => ({ isFetching: false }));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/context/register", () => ({
  useRegister: () => ({ session: { id: "s1" }, closeRegister, discrepancyThreshold: 5, fiscalDevice: false }),
}));
vi.mock("@/hooks/register/useExpectedCash", () => ({
  useExpectedCash: () => ({ expectedCash: 100, report: {}, isLoading: false, isError: false, refetch: vi.fn(), ...sales }),
}));
vi.mock("@/hooks/register/useRegisterReport", () => ({ useRegisterReport: () => ({ print: vi.fn(), currency: "GEL" }) }));
vi.mock("@/hooks/printer/usePrinterService", () => ({ usePrinterService: () => ({ getDefaultPrinter: () => null }) }));

beforeEach(() => closeRegister.mockClear());

it("does not close the shift while the last sales are still loading", async () => {
  sales.isFetching = true;
  const close = runHook(() => useCloseRegister(() => {}));
  expect(close.isLoading).toBe(true);
  await close.commitClose({ countedCash: 100 } as never);
  expect(closeRegister).not.toHaveBeenCalled();
});

it("closes once they are in", async () => {
  sales.isFetching = false;
  const close = runHook(() => useCloseRegister(() => {}));
  expect(close.isLoading).toBe(false);
  await close.commitClose({ countedCash: 100 } as never);
  expect(closeRegister).toHaveBeenCalledTimes(1);
});
