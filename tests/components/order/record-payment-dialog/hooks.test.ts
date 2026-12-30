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
  recordCash: vi.fn(async () => {}),
  retrieve: vi.fn(),
  createPaymentSession: vi.fn(),
  capture: vi.fn(),
  playSound: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: till.toast }));
vi.mock("@/utils/sounds", () => ({ playSound: till.playSound }));
vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/utils/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  safeStringify: String,
}));
vi.mock("@/config/medusa", () => ({
  getSdk: () => ({
    admin: {
      order: { update: vi.fn(async () => ({})), retrieve: till.retrieve },
      paymentCollection: { createPaymentSession: till.createPaymentSession },
      payment: { capture: till.capture },
    },
  }),
}));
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
  usePostSaleCash: () => ({ record: till.recordCash, openDrawer: till.openDrawer, isCashBlocked: false }),
}));
vi.mock("@/hooks/printer/usePrinterService", () => ({
  usePrinterService: () => ({ printOrderReceipt: vi.fn(), getDefaultPrinter: () => null }),
}));

const order = { id: "order_1", total: 20, currency_code: "gel", metadata: {} } as unknown as AdminOrder;
const dialog = (of = order) => runHook(() => useRecordPayment(of, true));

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

describe("a payment whose answer from the server is lost", () => {
  const timeout = () => Object.assign(new Error("Request timed out after 15s"), { name: "TimeoutError" });

  beforeEach(() => {
    till.type = "cash";
  });

  it("is finished, with its cash logged once, when the order turns out to be paid", async () => {
    till.processPaymentCollection.mockRejectedValue(timeout());
    till.retrieve.mockResolvedValue({ order: { ...order, payment_status: "captured" } });
    await dialog().handleConfirm();

    expect(till.recordCash).toHaveBeenCalledExactlyOnceWith(order, "payin", 20, expect.any(String));
    expect(till.toast.success).toHaveBeenCalledTimes(1);
    expect(till.toast.error).not.toHaveBeenCalled();
  });

  it("is finished for what an exchange left owing", async () => {
    let owed = 5;
    const topUp = { ...order, payment_collections: [{ id: "pc_1", status: "completed" }], summary: { pending_difference: 5 } } as unknown as AdminOrder;
    till.retrieve.mockImplementation(async () => ({
      order: {
        ...topUp,
        payment_status: "captured",
        summary: { pending_difference: owed },
        payment_collections: [{ id: "pc_1", status: "completed" }, { id: "pc_2", status: "not_paid", amount: 5 }],
      },
    }));
    till.createPaymentSession.mockResolvedValue({ payment_collection: { payments: [{ id: "pay_2" }] } });
    till.capture.mockImplementation(async () => {
      owed = 0;
      throw timeout();
    });
    await dialog(topUp).handleConfirm();

    expect(till.recordCash).toHaveBeenCalledExactlyOnceWith(topUp, "payin", 5, expect.any(String));
    expect(till.toast.error).not.toHaveBeenCalled();
  });

  it("is not sent again until the server can say whether it was paid", async () => {
    till.processPaymentCollection.mockRejectedValue(timeout());
    till.retrieve.mockRejectedValue(timeout());
    const { handleConfirm } = dialog();
    await handleConfirm();
    await handleConfirm();
    expect(till.processPaymentCollection).toHaveBeenCalledTimes(1);
    expect(till.recordCash).not.toHaveBeenCalled();

    till.retrieve.mockResolvedValue({ order: { ...order, payment_status: "captured" } });
    await handleConfirm();
    expect(till.processPaymentCollection).toHaveBeenCalledTimes(1);
    expect(till.recordCash).toHaveBeenCalledExactlyOnceWith(order, "payin", 20, expect.any(String));
    // The method on screen may be another one by now.
    expect(till.toast.success).toHaveBeenCalledExactlyOnceWith("The earlier payment was recorded: Till", expect.anything());
  });

  it("logs no cash when the order is still unpaid", async () => {
    till.processPaymentCollection.mockRejectedValue(timeout());
    till.retrieve.mockResolvedValue({ order: { ...order, payment_status: "not_paid" } });
    await dialog().handleConfirm();

    expect(till.recordCash).not.toHaveBeenCalled();
    expect(till.toast.success).not.toHaveBeenCalled();
    expect(till.toast.error).toHaveBeenCalledTimes(1);
  });
});

it("still finishes the payment when its cash could not be logged, and says what to log by hand", async () => {
  till.type = "cash";
  till.recordCash.mockRejectedValueOnce(new Error("disk full"));
  await dialog().handleConfirm();

  expect(till.toast.success).toHaveBeenCalledTimes(1);
  expect(till.openDrawer).toHaveBeenCalledTimes(1);
  expect(till.toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/20.*not logged/));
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
