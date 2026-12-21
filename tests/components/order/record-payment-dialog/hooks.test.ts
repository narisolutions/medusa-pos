import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardEvent } from "react";
import type { AdminOrder } from "@medusajs/types";
import { useRecordPayment } from "@/components/order/record-payment-dialog/hooks";
import { runHook } from "../../../run-hook";

const till = vi.hoisted(() => ({
  type: "card",
  customerPaid: "20",
  handleCashValueChange: vi.fn(),
  processPaymentCollection: vi.fn(async () => {}),
  openDrawer: vi.fn(),
  playSound: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: till.toast }));
vi.mock("@/utils/sounds", () => ({ playSound: till.playSound }));
vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/config/medusa", () => ({ getSdk: () => ({ admin: { order: { update: vi.fn(async () => ({})) } } }) }));
vi.mock("@/hooks/queries/useQueryStore", () => ({
  useQueryStore: () => ({
    data: { metadata: { pos: { payment_methods: [{ id: "pp_till_pos", label: "Till", type: till.type, enabled: true }] } } },
  }),
}));
vi.mock("@/hooks/order/useCashTender", () => ({
  useCashTender: () => ({
    customerPaid: till.customerPaid,
    change: 0,
    canProcessPayment: true,
    handleCashValueChange: till.handleCashValueChange,
  }),
}));
vi.mock("@/hooks/order/useOrderProcessing", () => ({
  useOrderProcessing: () => ({ processPaymentCollection: till.processPaymentCollection }),
}));
vi.mock("@/hooks/order/usePostSaleCash", () => ({
  usePostSaleCash: () => ({ record: vi.fn(), openDrawer: till.openDrawer, isCashBlocked: false }),
}));
vi.mock("@/hooks/printer/usePrinterService", () => ({
  usePrinterService: () => ({ printOrderReceipt: vi.fn(), getDefaultPrinter: () => null }),
}));

const order = { id: "order_1", total: 20, currency_code: "gel", metadata: {} } as unknown as AdminOrder;
const dialog = () => runHook(() => useRecordPayment(order));

beforeEach(() => {
  vi.clearAllMocks();
  till.type = "card";
  till.customerPaid = "20";
  till.processPaymentCollection.mockResolvedValue(undefined);
});

it("takes one payment for a double tap", async () => {
  const { handleConfirm } = dialog();

  await Promise.all([handleConfirm(), handleConfirm()]);
  expect(till.processPaymentCollection).toHaveBeenCalledTimes(1);

  await handleConfirm();
  expect(till.processPaymentCollection).toHaveBeenCalledTimes(2);
});

it("shows the server's reason when the payment is refused", async () => {
  till.processPaymentCollection.mockRejectedValue(
    Object.assign(new Error("HTTP 400: Bad Request"), { status: 400, body: { message: "Order is canceled" } })
  );
  await dialog().handleConfirm();
  expect(till.toast.error).toHaveBeenCalledExactlyOnceWith("Order is canceled");
});

describe("the cash drawer", () => {
  it("opens once for cash", async () => {
    till.type = "cash";
    const { handleConfirm } = dialog();
    await Promise.all([handleConfirm(), handleConfirm()]);
    expect(till.openDrawer).toHaveBeenCalledTimes(1);
  });

  it("stays shut for a card, and for cash that was not recorded", async () => {
    await dialog().handleConfirm();
    till.type = "cash";
    till.processPaymentCollection.mockRejectedValue(new Error("refused"));
    await dialog().handleConfirm();
    expect(till.openDrawer).not.toHaveBeenCalled();
  });
});

describe("the cash field", () => {
  const press = (keys: string[], gap: number) => {
    const { handleCashKeyDown } = dialog();
    keys.forEach((key, i) =>
      handleCashKeyDown({ key, timeStamp: 1000 + i * gap, preventDefault: vi.fn() } as unknown as KeyboardEvent)
    );
  };

  it("puts the amount back after a scan, with a sound and a message", () => {
    till.customerPaid = "50";
    press([..."4860000000017", "Enter"], 8);
    expect(till.handleCashValueChange).toHaveBeenCalledExactlyOnceWith("50");
    expect(till.playSound).toHaveBeenCalledExactlyOnceWith("scanError");
    expect(till.toast.error).toHaveBeenCalledTimes(1);
  });

  it("leaves a typed amount alone", () => {
    press([..."125.50", "Enter"], 120);
    expect(till.handleCashValueChange).not.toHaveBeenCalled();
    expect(till.toast.error).not.toHaveBeenCalled();
  });
});
