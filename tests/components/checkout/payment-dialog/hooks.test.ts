import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePaymentModal } from "@/components/checkout/payment-dialog/hooks";
import { useCartStore } from "@/context/cart";
import { initCurrencyPrefs } from "@/utils/settings/preferences";
import { DEFAULT_PREFERENCES } from "@/utils/settings/preferences/defaults";
import { runHook } from "../../../run-hook";

const till = vi.hoisted(() => ({
  method: "pp_cash_pos",
  addMovement: vi.fn(async () => {}),
  processPaymentCollection: vi.fn(async () => {}),
  processFulfillment: vi.fn(async () => true),
  draftOrder: { retrieve: vi.fn(), update: vi.fn(async () => ({})), convertToOrder: vi.fn() },
  order: { retrieve: vi.fn(), complete: vi.fn(async () => ({})), update: vi.fn(async () => ({})) },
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
    processFulfillment: till.processFulfillment,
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

describe("a sale whose answer from the server is lost", () => {
  const timeout = () => Object.assign(new Error("Request timed out after 15s"), { name: "TimeoutError" });
  const http = (status: number, message: string) =>
    Object.assign(new Error(`HTTP ${status}`), { status, body: { message } });
  const wine = { variant_id: "v1", title: "Wine", quantity: 1, unit_price: 49.98, metadata: {} };
  const cart = () => useCartStore.getState();
  const messages = () => [...toast.error.mock.calls, ...toast.warning.mock.calls].map(([message]) => String(message));

  let sale = 0;
  // Like Medusa: converting keeps the id, and the draft route then answers 404.
  const server = { id: "", converted: false, paid: false, ordersDown: false };

  beforeEach(() => {
    Object.assign(server, { id: `order_lost_${++sale}`, converted: false, paid: false, ordersDown: false });
    till.processFulfillment.mockResolvedValue(true);
    till.draftOrder.retrieve.mockImplementation(async () => {
      if (server.converted) throw http(404, "Order not found");
      return { draft_order: { id: server.id, display_id: 12, created_at: TODAY, total: 49.98, metadata: {} } };
    });
    till.order.retrieve.mockImplementation(async () => {
      if (server.ordersDown) throw timeout();
      return {
        order: {
          id: server.id,
          display_id: 12,
          status: server.converted ? "pending" : "draft",
          is_draft_order: !server.converted,
          payment_status: server.paid ? "captured" : "not_paid",
        },
      };
    });
    till.draftOrder.convertToOrder.mockImplementation(async () => {
      if (server.converted) throw http(400, `Order ${server.id} is not a draft order`);
      server.converted = true;
      return { order: { id: server.id } };
    });
    cart().adoptDraftOrder({ draftOrderId: server.id, items: [wine], metadata: {} });
  });

  const dialog = () => runHook(() => usePaymentModal(server.id, vi.fn(), true));
  const loseConversion = (whenDone: () => void = () => {}) =>
    till.draftOrder.convertToOrder.mockImplementationOnce(async () => {
      server.converted = true;
      whenDone();
      throw timeout();
    });

  it("takes payment on the order that was created", async () => {
    loseConversion();
    const order = await dialog().handleProcessPayment();

    expect(order?.id).toBe(server.id);
    expect(till.draftOrder.convertToOrder).toHaveBeenCalledTimes(1);
    expect(till.processPaymentCollection).toHaveBeenCalledTimes(1);
    expect(cart()).toMatchObject({ items: [], draftOrderId: null });
    expect(messages()).toEqual([]);
  });

  it("takes payment on the order that was created when the server answered with an error", async () => {
    till.draftOrder.convertToOrder.mockImplementationOnce(async () => {
      server.converted = true;
      throw http(502, "Bad gateway");
    });
    const order = await dialog().handleProcessPayment();

    expect(order?.id).toBe(server.id);
    expect(till.draftOrder.convertToOrder).toHaveBeenCalledTimes(1);
    expect(till.processPaymentCollection).toHaveBeenCalledTimes(1);
    expect(messages()).toEqual([]);
  });

  it("delivers the order that was created when it is paid later", async () => {
    loseConversion();
    const order = await dialog().handleDeliverPayLater();

    expect(order?.id).toBe(server.id);
    expect(till.draftOrder.convertToOrder).toHaveBeenCalledTimes(1);
    expect(till.processFulfillment).toHaveBeenCalledTimes(1);
    expect(till.processPaymentCollection).not.toHaveBeenCalled();
    expect(cart()).toMatchObject({ items: [], draftOrderId: null });
  });

  it("can be tapped again when the server never got the request", async () => {
    till.draftOrder.convertToOrder.mockRejectedValueOnce(timeout());
    expect(await dialog().handleProcessPayment()).toBeNull();
    expect(cart()).toMatchObject({ items: [wine], draftOrderId: server.id });
    expect(till.processPaymentCollection).not.toHaveBeenCalled();

    expect((await dialog().handleProcessPayment())?.id).toBe(server.id);
    expect(till.processPaymentCollection).toHaveBeenCalledTimes(1);
  });

  it("finishes on the next tap when the order could not be looked up either", async () => {
    loseConversion(() => (server.ordersDown = true));
    expect(await dialog().handleProcessPayment()).toBeNull();
    expect(cart()).toMatchObject({ items: [wine], draftOrderId: server.id });
    expect(till.processPaymentCollection).not.toHaveBeenCalled();

    server.ordersDown = false;
    expect((await dialog().handleProcessPayment())?.id).toBe(server.id);
    expect(till.draftOrder.convertToOrder).toHaveBeenCalledTimes(1);
    expect(till.processPaymentCollection).toHaveBeenCalledTimes(1);
  });

  it("is no longer marked pay-later when the next tap takes the money", async () => {
    loseConversion(() => (server.ordersDown = true));
    await dialog().handleDeliverPayLater();
    server.ordersDown = false;
    till.order.retrieve.mockResolvedValueOnce({
      order: { id: server.id, display_id: 12, status: "pending", payment_status: "not_paid", metadata: { pay_later: true, note: "gift" } },
    });
    await dialog().handleProcessPayment();

    expect(till.order.update).toHaveBeenCalledExactlyOnceWith(server.id, {
      metadata: { pay_later: "", note: "gift", register_session_id: "s_today" },
    });
  });

  describe("and then can't have its checkout details updated", () => {
    const firstTry = { pay_later: true, register_session_id: "s_today" };
    /** Converted as pay-later by a try whose answer was lost; `saved` is what the order carries now. */
    const convertedPayLater = async () => {
      loseConversion(() => (server.ordersDown = true));
      await dialog().handleDeliverPayLater();
      server.ordersDown = false;
      let saved: Record<string, unknown> = firstTry;
      till.order.retrieve.mockImplementation(async () => ({
        order: { id: server.id, display_id: 12, status: "pending", payment_status: "not_paid", metadata: saved },
      }));
      vi.clearAllMocks();
      return { save: (metadata: Record<string, unknown>) => (saved = metadata) };
    };

    it("records no payment and keeps the sale, then pays once on the next tap", async () => {
      await convertedPayLater();
      till.order.update.mockRejectedValueOnce(http(500, "Database is busy"));
      expect(await dialog().handleProcessPayment()).toBeNull();
      expect(till.processPaymentCollection).not.toHaveBeenCalled();
      expect(messages()).toEqual(["Database is busy"]);
      expect(cart()).toMatchObject({ items: [wine], draftOrderId: server.id });

      expect((await dialog().handleProcessPayment())?.id).toBe(server.id);
      expect(till.order.update).toHaveBeenLastCalledWith(server.id, {
        metadata: { pay_later: "", register_session_id: "s_today" },
      });
      expect(till.processPaymentCollection).toHaveBeenCalledTimes(1);
    });

    it("pays on the next tap without writing again when only the answer was lost", async () => {
      const order = await convertedPayLater();
      till.order.update.mockImplementationOnce(async () => {
        order.save({ register_session_id: "s_today" });
        throw timeout();
      });
      expect(await dialog().handleProcessPayment()).toBeNull();

      expect((await dialog().handleProcessPayment())?.id).toBe(server.id);
      expect(till.order.update).toHaveBeenCalledTimes(1);
      expect(till.processPaymentCollection).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ["paid", true],
    ["saved unpaid", false],
  ])("takes no money for a sale another till already %s, and names the order", async (_name, paid) => {
    Object.assign(server, { converted: true, paid });
    expect(await dialog().handleProcessPayment()).toBeNull();

    expect(till.processPaymentCollection).not.toHaveBeenCalled();
    expect(messages()).toEqual([expect.stringContaining("#12")]);
  });

  it("takes no money when the order was paid before this till looked it up", async () => {
    loseConversion(() => (server.paid = true));
    expect(await dialog().handleProcessPayment()).toBeNull();

    expect(till.processPaymentCollection).not.toHaveBeenCalled();
    expect(messages()).toEqual([expect.stringContaining("#12")]);
  });

  it.each(["handleProcessPayment", "handleDeliverPayLater"] as const)(
    "clears the cart and names the saved order when it cannot be read after converting (%s)",
    async (pay) => {
      server.ordersDown = true;
      await dialog()[pay]();

      expect(cart()).toMatchObject({ items: [], draftOrderId: null });
      expect(till.processPaymentCollection).not.toHaveBeenCalled();
      expect(messages()).toEqual([expect.stringContaining("#12")]);
    }
  );

  it("shows the reason when converting is refused, and keeps the sale", async () => {
    till.draftOrder.convertToOrder.mockRejectedValueOnce(http(400, "Not enough stock"));
    expect(await dialog().handleProcessPayment()).toBeNull();

    expect(messages()).toEqual(["Not enough stock"]);
    expect(cart()).toMatchObject({ items: [wine], draftOrderId: server.id });
  });
});
