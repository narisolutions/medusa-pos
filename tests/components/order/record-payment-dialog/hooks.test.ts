import { expect, it, vi } from "vitest";
import type { AdminOrder } from "@medusajs/types";
import { useRecordPayment } from "@/components/order/record-payment-dialog/hooks";
import { runHook } from "../../../run-hook";

const processPaymentCollection = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/config/medusa", () => ({ getSdk: () => ({ admin: { order: {} } }) }));
vi.mock("@/hooks/queries/useQueryStore", () => ({
  useQueryStore: () => ({
    data: { metadata: { pos: { payment_methods: [{ id: "pp_card_pos", label: "Card", type: "card", enabled: true }] } } },
  }),
}));
vi.mock("@/hooks/order/useOrderProcessing", () => ({ useOrderProcessing: () => ({ processPaymentCollection }) }));
vi.mock("@/hooks/order/usePostSaleCash", () => ({ usePostSaleCash: () => ({ record: vi.fn(), isCashBlocked: false }) }));
vi.mock("@/hooks/printer/usePrinterService", () => ({
  usePrinterService: () => ({ printOrderReceipt: vi.fn(), getDefaultPrinter: () => null }),
}));

it("takes one payment for a double tap", async () => {
  const order = { id: "order_1", total: 20, currency_code: "gel", metadata: {} } as unknown as AdminOrder;
  const { handleConfirm } = runHook(() => useRecordPayment(order));

  await Promise.all([handleConfirm(), handleConfirm()]);
  expect(processPaymentCollection).toHaveBeenCalledTimes(1);

  await handleConfirm();
  expect(processPaymentCollection).toHaveBeenCalledTimes(2);
});
