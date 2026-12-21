import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePaymentModal } from "@/components/checkout/payment-dialog/hooks";
import { initCurrencyPrefs } from "@/utils/settings/preferences";
import { DEFAULT_PREFERENCES } from "@/utils/settings/preferences/defaults";
import { runHook } from "../../../run-hook";

const till = vi.hoisted(() => ({
  method: "pp_cash_pos",
  addMovement: vi.fn(async () => {}),
  processPaymentCollection: vi.fn(async () => {}),
  draftOrder: { retrieve: vi.fn(), update: vi.fn(async () => ({})), convertToOrder: vi.fn() },
  order: { retrieve: vi.fn(), complete: vi.fn(async () => ({})) },
}));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/utils/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  safeStringify: String,
}));
vi.mock("@/utils/sounds", () => ({ playSound: vi.fn() }));
vi.mock("@/utils/storage", () => ({
  default: { getItem: vi.fn(async () => undefined), setItem: vi.fn(async () => {}), removeItem: vi.fn(async () => {}) },
}));
vi.mock("@/config/medusa", () => ({ getSdk: () => ({ admin: { draftOrder: till.draftOrder, order: till.order } }) }));
vi.mock("@/components/checkout/hooks", () => ({
  useCheckout: () => ({ selectedPaymentMethod: till.method, setPaymentMethod: vi.fn() }),
}));
vi.mock("@/context/register", () => ({
  useRegister: () => ({
    enabled: true,
    isOpen: true,
    session: { id: "s_today", status: "open", openedAt: "2026-12-21T06:00:00Z", movements: [] },
    addMovement: till.addMovement,
  }),
}));
vi.mock("@/hooks/queries/useQueryStore", () => ({
  useQueryStore: () => ({
    data: {
      metadata: {
        pos: {
          payment_methods: [
            { id: "pp_cash_pos", label: "Cash", type: "cash", enabled: true },
            { id: "pp_card_pos", label: "Card", type: "card", enabled: true },
          ],
        },
      },
    },
  }),
}));
vi.mock("@/hooks/order/useOrderProcessing", () => ({
  useOrderProcessing: () => ({
    processPaymentCollection: till.processPaymentCollection,
    processFulfillment: vi.fn(async () => true),
  }),
}));
vi.mock("@/hooks/printer/usePrinterService", () => ({ usePrinterService: () => ({ getDefaultPrinter: () => null }) }));

const YESTERDAY = "2026-12-20T17:00:00Z";
const TODAY = "2026-12-21T09:00:00Z";

const payFor = async (createdAt: string) => {
  till.draftOrder.retrieve.mockResolvedValue({
    draft_order: { id: "order_1", display_id: 12, created_at: createdAt, total: 49.98, metadata: {} },
  });
  till.draftOrder.convertToOrder.mockResolvedValue({ order: { id: "order_1" } });
  till.order.retrieve.mockResolvedValue({ order: { id: "order_1", display_id: 12, payment_status: "not_paid" } });
  return runHook(() => usePaymentModal("order_1", vi.fn(), true)).handleProcessPayment();
};

beforeEach(() => {
  vi.clearAllMocks();
  till.method = "pp_cash_pos";
  till.processPaymentCollection.mockResolvedValue(undefined);
  till.addMovement.mockResolvedValue(undefined);
  initCurrencyPrefs(DEFAULT_PREFERENCES.currency);
});

describe("paying a sale parked before this shift opened", () => {
  it("logs its cash as a pay-in, since the shift does not load the order", async () => {
    await payFor(YESTERDAY);
    expect(till.addMovement).toHaveBeenCalledExactlyOnceWith("payin", 49.98, "Order #12: parked sale paid in cash");
  });

  it("logs what went into the drawer when cash is rounded", async () => {
    initCurrencyPrefs({ ...DEFAULT_PREFERENCES.currency, cashRounding: { enabled: true, increment: 0.05 } });
    await payFor(YESTERDAY);
    expect(till.addMovement).toHaveBeenCalledExactlyOnceWith("payin", 50, expect.any(String));
  });

  it("still finishes the paid sale when the pay-in could not be logged", async () => {
    till.addMovement.mockRejectedValue(new Error("disk full"));
    const order = await payFor(YESTERDAY);
    expect(order?.id).toBe("order_1");
    expect(till.order.complete).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("logs nothing for a card", async () => {
    till.method = "pp_card_pos";
    await payFor(YESTERDAY);
    expect(till.addMovement).not.toHaveBeenCalled();
  });

  it("logs nothing when the payment failed", async () => {
    till.processPaymentCollection.mockRejectedValue(new Error("capture failed"));
    await payFor(YESTERDAY);
    expect(till.addMovement).not.toHaveBeenCalled();
  });

  it("logs nothing for this shift's own sale, which is counted already", async () => {
    await payFor(TODAY);
    expect(till.addMovement).not.toHaveBeenCalled();
  });
});

describe("a sale the server refuses", () => {
  it("shows the server's reason", async () => {
    till.draftOrder.retrieve.mockRejectedValue(
      Object.assign(new Error("HTTP 400: Bad Request"), { status: 400, body: { message: "Region is not active" } })
    );
    await runHook(() => usePaymentModal("order_1", vi.fn(), true)).handleProcessPayment();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("Region is not active");
  });
});
