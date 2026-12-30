import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CartItem } from "@/types/utils";
import { CheckoutProvider, useCheckout } from "@/components/checkout/hooks";
import { useCartStore } from "@/context/cart";
import { runHook } from "../../run-hook";

const draftOrder = vi.hoisted(() => ({
  create: vi.fn(),
  retrieve: vi.fn(),
  delete: vi.fn(),
  beginEdit: vi.fn(),
  addItems: vi.fn(),
  updateItem: vi.fn(),
  update: vi.fn(),
  confirmEdit: vi.fn(),
}));
const retrieveOrder = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));

vi.mock("sonner", () => ({ toast }));
vi.mock("@/utils/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  safeStringify: String,
}));
vi.mock("@/utils/storage", () => ({
  default: { getItem: vi.fn(async () => undefined), setItem: vi.fn(async () => {}), removeItem: vi.fn(async () => {}) },
}));
vi.mock("@/config/medusa", () => ({ getSdk: () => ({ admin: { draftOrder, order: { listChanges: async () => ({ order_changes: [] }), retrieve: retrieveOrder } } }) }));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/context/register", () => ({ useRegister: () => ({ enabled: false, isOpen: false }) }));
vi.mock("@/context/sales-channel", () => ({
  useSalesChannel: (select: (s: unknown) => unknown) => select({ salesChannelId: "sc_1" }),
}));
vi.mock("@/hooks/queries/useQueryRegion", () => ({
  useQueryRegion: () => ({ data: { defaultRegion: { id: "reg_1", currency_code: "gel", countries: [{ iso_2: "ge" }] } } }),
}));
vi.mock("@/hooks/queries/useQueryStore", () => ({
  useQueryStore: () => ({ data: { metadata: { pos: { guest_customer_email: "guest@example.com" } } } }),
}));
vi.mock("@/hooks/queries/useQueryShippingOption", () => ({ useQueryShippingOption: () => ({ data: [] }) }));

const line = (id: string): CartItem => ({ variant_id: id, title: id, quantity: 1, unit_price: 10, metadata: {} });
const cart = () => useCartStore.getState();

/** The hook sees the cart as it is now: a server render reads the store's initial state. */
const checkout = () => {
  Object.assign(useCartStore.getInitialState(), {
    items: cart().items,
    metadata: cart().metadata,
    draftOrderId: cart().draftOrderId,
    isSynced: cart().isSynced,
  });
  return runHook(useCheckout, CheckoutProvider);
};

beforeEach(() => {
  vi.clearAllMocks();
  for (const call of Object.values(draftOrder)) call.mockReset().mockResolvedValue({});
  draftOrder.create.mockResolvedValue({ draft_order: { id: "draft_1" } });
  draftOrder.retrieve.mockResolvedValue({ draft_order: { id: "draft_1", items: [], metadata: {} } });
  retrieveOrder.mockReset().mockResolvedValue({ order: { id: "draft_old", status: "draft" } });
  cart().releaseDraftOrder();
  checkout().handleCloseModal();
});

describe("clearing a sale that has a draft", () => {
  it("keeps what the next customer scans while the old draft is still being deleted", async () => {
    let finishDelete: (response: unknown) => void = () => {};
    draftOrder.delete.mockReturnValue(new Promise((resolve) => (finishDelete = resolve)));
    cart().adoptDraftOrder({ draftOrderId: "draft_old", items: [line("old")], metadata: {} });

    const clearing = checkout().handleClearItems();
    cart().setItems([line("next")]);
    finishDelete({});
    await clearing;

    expect(draftOrder.delete).toHaveBeenCalledWith("draft_old");
    expect(cart().items.map((item) => item.variant_id)).toEqual(["next"]);
    expect(cart().draftOrderId).toBeNull();
  });

  it("keeps the sale brought back with Undo during the delete", async () => {
    let finishDelete: (response: unknown) => void = () => {};
    draftOrder.delete.mockReturnValue(new Promise((resolve) => (finishDelete = resolve)));
    cart().adoptDraftOrder({ draftOrderId: "draft_old", items: [line("old")], metadata: {} });

    const clearing = checkout().handleClearItems();
    toast.success.mock.calls[0][1].action.onClick();
    finishDelete({});
    await clearing;

    expect(cart().items.map((item) => item.variant_id)).toEqual(["old"]);
  });

  it("says so when the draft could not be deleted, since it is still parked", async () => {
    draftOrder.delete.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));
    cart().adoptDraftOrder({ draftOrderId: "draft_old", items: [line("old")], metadata: {} });

    await checkout().handleClearItems();

    expect(cart().items).toEqual([]);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("clears without an error when the sale is already saved as an order, so there is no draft left", async () => {
    draftOrder.delete.mockRejectedValue(Object.assign(new Error("One or more orders are not draft"), { status: 500 }));
    retrieveOrder.mockResolvedValue({ order: { id: "draft_old", display_id: 12, status: "pending" } });
    cart().adoptDraftOrder({ draftOrderId: "draft_old", items: [line("old")], metadata: {} });

    await checkout().handleClearItems();

    expect(cart().items).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("taking payment", () => {
  const draftLines = () =>
    draftOrder.addItems.mock.calls.flatMap(([, { items }]) => items.map((item: CartItem) => item.variant_id));

  it("puts an item that reaches the cart while payment is being prepared on the sale", async () => {
    cart().setItems([line("a")]);
    cart().updateMetadata({ payment_method: "pp_cash_pos" });
    draftOrder.confirmEdit.mockImplementationOnce(async () => {
      cart().setItems([...cart().items, line("late")]);
      draftOrder.retrieve.mockResolvedValue({
        draft_order: { id: "draft_1", metadata: {}, items: [{ id: "li_a", ...line("a") }] },
      });
    });

    await checkout().handleOpenModal();

    expect(draftLines()).toEqual(["a", "late"]);
    expect(cart().isSynced).toBe(true);
  });

  it("takes no new items from the moment payment is prepared until it is closed", async () => {
    cart().setItems([line("a")]);
    cart().updateMetadata({ payment_method: "pp_cash_pos" });
    const sale = checkout();
    let whilePreparing = false;
    draftOrder.confirmEdit.mockImplementationOnce(async () => {
      whilePreparing = sale.isPaymentInProgress();
    });

    expect(sale.isPaymentInProgress()).toBe(false);
    await sale.handleOpenModal();

    expect(whilePreparing).toBe(true);
    expect(sale.isPaymentInProgress()).toBe(true);
    sale.handleCloseModal();
    expect(sale.isPaymentInProgress()).toBe(false);
  });

  it("takes the next sale's first item once the paid cart is empty, with the success screen still up", async () => {
    cart().setItems([line("a")]);
    cart().updateMetadata({ payment_method: "pp_cash_pos" });
    const sale = checkout();
    await sale.handleOpenModal();

    cart().clearItems();

    expect(sale.isPaymentInProgress()).toBe(false);
  });

  it("takes items again when payment could not be prepared", async () => {
    draftOrder.create.mockRejectedValue(new Error("offline"));
    cart().setItems([line("a")]);
    cart().updateMetadata({ payment_method: "pp_cash_pos" });
    const sale = checkout();

    await sale.handleOpenModal();

    expect(sale.isPaymentInProgress()).toBe(false);
  });

  it("does not open for a cart that was emptied while payment was prepared", async () => {
    cart().setItems([line("a")]);
    cart().updateMetadata({ payment_method: "pp_cash_pos" });
    const sale = checkout();
    draftOrder.confirmEdit.mockImplementationOnce(async () => cart().removeItem("a"));

    await sale.handleOpenModal();
    // Not being paid, so the next scan starts an ordinary sale instead of one under a payment window.
    cart().setItems([line("next")]);

    expect(sale.isPaymentInProgress()).toBe(false);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("is not prepared at all for an empty cart", async () => {
    cart().updateMetadata({ payment_method: "pp_cash_pos" });
    await checkout().handleOpenModal();
    expect(draftOrder.create).not.toHaveBeenCalled();
  });

  /** Runs `act` in the middle of preparing payment for lines a and b, then lets it finish. */
  const whilePreparing = async (act: (sale: ReturnType<typeof checkout>) => void) => {
    cart().setItems([line("a"), line("b")]);
    cart().updateMetadata({ payment_method: "pp_cash_pos" });
    const sale = checkout();
    draftOrder.confirmEdit.mockImplementationOnce(async () => act(sale));
    await sale.handleOpenModal();
    return cart().items.map((item) => [item.variant_id, item.quantity]);
  };
  const untouched = [["a", 1], ["b", 1]];

  it("keeps a line whose remove button is hit while payment is prepared", async () => {
    expect(await whilePreparing((sale) => sale.handleRemoveItem("a"))).toEqual(untouched);
  });

  it("keeps quantities while − or + is still held down from before", async () => {
    expect(await whilePreparing((sale) => sale.handleQuantityChange("a", -1))).toEqual(untouched);
    expect(await whilePreparing((sale) => sale.handleQuantityChange("a", 1))).toEqual(untouched);
  });

  it("does not bring a removed line back with Undo", async () => {
    cart().setItems([line("a"), line("b"), line("removed")]);
    checkout().handleRemoveItem("removed");
    const undo = toast.success.mock.calls[0][1].action.onClick;
    expect(await whilePreparing(() => undo())).toEqual(untouched);
  });

  it("does not bring a cleared cart back with Undo", async () => {
    cart().setItems([line("cleared")]);
    await checkout().handleClearItems();
    const undo = toast.success.mock.calls[0][1].action.onClick;
    expect(await whilePreparing(() => undo())).toEqual(untouched);
  });

  it("is refused a second time, and Clear with it, for a cashier who left checkout and came back", async () => {
    const cleared = await whilePreparing(() => {
      const again = checkout();
      void again.handleOpenModal();
      void again.handleClearItems();
    });
    expect(cleared).toEqual(untouched);
    expect(draftOrder.create).toHaveBeenCalledTimes(1);
  });

  it("waits for a customer change that is still being saved", async () => {
    let saved: (response: unknown) => void = () => {};
    cart().adoptDraftOrder({ draftOrderId: "draft_1", items: [line("a")], metadata: { payment_method: "pp_cash_pos" } });
    draftOrder.update.mockReturnValueOnce(new Promise((resolve) => (saved = resolve)));

    const attaching = checkout().attachCustomerToDraftOrder("cus_1", "a@example.com");
    const sale = checkout();
    await sale.handleOpenModal();
    expect(sale.isPaymentInProgress()).toBe(false);

    saved({});
    await attaching;
    await checkout().handleOpenModal();
    expect(sale.isPaymentInProgress()).toBe(true);
  });

  it("keeps its customer: a change is refused while payment is prepared", async () => {
    let refused: unknown;
    await whilePreparing((sale) => void sale.attachCustomerToDraftOrder("cus_1", "a@example.com").catch((e) => (refused = e)));
    expect(refused).toBeInstanceOf(Error);
    expect(cart().metadata).not.toHaveProperty("customer_id");
  });
});
