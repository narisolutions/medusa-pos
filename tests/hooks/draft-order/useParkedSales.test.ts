import { beforeEach, describe, expect, it, vi } from "vitest";
import { useParkedSales } from "@/hooks/draft-order/useParkedSales";
import { useCartStore } from "@/context/cart";
import { runHook } from "../../run-hook";

const deleteDraft = vi.hoisted(() => vi.fn());
const draftOrder = vi.hoisted(() => ({
  create: vi.fn(),
  retrieve: vi.fn(),
  beginEdit: vi.fn(),
  addItems: vi.fn(),
  update: vi.fn(),
  confirmEdit: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));

vi.mock("sonner", () => ({ toast }));
vi.mock("@/utils/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  safeStringify: String,
}));
vi.mock("@/utils/storage", () => ({
  default: { getItem: vi.fn(async () => undefined), setItem: vi.fn(async () => {}), removeItem: vi.fn(async () => {}) },
}));
vi.mock("@/config/medusa", () => ({ getSdk: () => ({ admin: { draftOrder: { ...draftOrder, delete: deleteDraft }, order: { listChanges: async () => ({ order_changes: [] }) } } }) }));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), fetchQuery: vi.fn(async () => []) }),
}));
vi.mock("@/context/register", () => ({ useRegister: () => ({ enabled: false, isOpen: false }) }));
vi.mock("@/context/sales-channel", () => ({
  useSalesChannel: (select: (s: unknown) => unknown) => select({ salesChannelId: "sc_1" }),
}));
vi.mock("@/hooks/queries/useQueryRegion", () => ({ useQueryRegion: () => ({ data: { defaultRegion: { id: "reg_1", countries: [] } } }) }));
vi.mock("@/hooks/queries/useQueryStore", () => ({ 
  useQueryStore: () => ({ data: { metadata: { pos: { guest_customer_email: "guest@example.com" } } } }),
}));
vi.mock("@/hooks/queries/useQueryProducts", () => ({ fetchProducts: vi.fn(async () => []) }));
vi.mock("@/hooks/queries/useQueryShippingOption", () => ({ useQueryShippingOption: () => ({ data: [] }) }));

const failure = (status?: number) => Object.assign(new Error("failed"), status ? { status } : {});

beforeEach(() => {
  vi.clearAllMocks();
  useCartStore.getState().releaseDraftOrder();
});

describe("discarding a parked sale", () => {
  it.each([
    ["a server error", failure(500)],
    ["no connection", "error sending request for url"],
  ])("does not say it was discarded after %s", async (_name, error) => {
    deleteDraft.mockRejectedValue(error);

    await runHook(useParkedSales).discardParkedSale("draft_1");

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("keeps the cart of a sale that is open on this till and could not be discarded", async () => {
    deleteDraft.mockRejectedValue(failure(500));
    const item = { variant_id: "v1", title: "Wine", quantity: 1, unit_price: 10 };
    useCartStore.getState().adoptDraftOrder({ draftOrderId: "draft_1", items: [item], metadata: {} });

    await runHook(useParkedSales).discardParkedSale("draft_1");

    expect(useCartStore.getState()).toMatchObject({ draftOrderId: "draft_1", items: [item] });
  });

  it.each([
    ["deleted", () => deleteDraft.mockResolvedValue({})],
    ["already gone", () => deleteDraft.mockRejectedValue(failure(404))],
  ])("confirms it when the draft is %s", async (_name, arrange) => {
    arrange();

    await runHook(useParkedSales).discardParkedSale("draft_1");

    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("the parked page while a sale is still being saved for payment", () => {
  const wine = { variant_id: "v1", title: "Wine", quantity: 1, unit_price: 10, metadata: {} };
  const cart = () => useCartStore.getState();
  const parked = () => {
    Object.assign(useCartStore.getInitialState(), { items: cart().items, draftOrderId: cart().draftOrderId });
    return runHook(useParkedSales);
  };

  it("does not resume, park or discard, so the sale being saved keeps its own draft", async () => {
    for (const call of Object.values(draftOrder)) call.mockReset().mockResolvedValue({});
    draftOrder.retrieve.mockImplementation(async (id: string) => ({ draft_order: { id, items: [], metadata: {} } }));
    let created: (response: unknown) => void = () => {};
    draftOrder.create.mockReturnValue(new Promise((resolve) => (created = resolve)));
    cart().setItems([wine]);

    const saving = parked().ensureDraftOrderSynced();
    const page = parked();
    expect(page.refuseWhileSaving()).toBe(true);
    expect(await page.resumeParkedSale("draft_other")).toBe(false);
    expect(await page.parkCurrentSale("Table")).toBe(false);
    await page.discardParkedSale("draft_other");
    created({ draft_order: { id: "draft_1" } });
    await saving;

    expect(deleteDraft).not.toHaveBeenCalled();
    expect(draftOrder.create).toHaveBeenCalledTimes(1);
    expect(cart()).toMatchObject({ draftOrderId: "draft_1", items: [wine] });
    expect(cart().metadata.park_label).toBeUndefined();
    expect(parked().refuseWhileSaving()).toBe(false);
  });

  it("does not replace a sale started while a parked one was slow to load", async () => {
    let loaded: (response: unknown) => void = () => {};
    draftOrder.retrieve.mockReset().mockReturnValue(new Promise((resolve) => (loaded = resolve)));

    const resuming = parked().resumeParkedSale("draft_slow");
    cart().setItems([wine]);
    loaded({ draft_order: { id: "draft_slow", items: [], metadata: {} } });

    expect(await resuming).toBe(false);
    expect(cart()).toMatchObject({ draftOrderId: null, items: [wine] });
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("resumes as usual into an empty cart", async () => {
    draftOrder.retrieve.mockReset().mockResolvedValue({ draft_order: { id: "draft_2", items: [], metadata: {} } });
    expect(await parked().resumeParkedSale("draft_2")).toBe(true);
    expect(cart().draftOrderId).toBe("draft_2");
  });
});
