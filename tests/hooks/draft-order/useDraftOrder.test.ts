import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDraftOrder } from "@/hooks/draft-order/useDraftOrder";
import { useCartStore } from "@/context/cart";
import type { CartItem } from "@/types/utils";
import { runHook } from "../../run-hook";

type Line = CartItem & { id: string };

const timeout = () => Object.assign(new Error("Request timed out after 15s"), { name: "TimeoutError" });
const http = (status: number, message: string) => Object.assign(new Error(`HTTP ${status}`), { status, body: { message } });

// Like Medusa: changes wait in the open edit, unseen on the draft, until it is confirmed.
const server = vi.hoisted(() => ({
  lines: [] as Line[],
  edit: null as Line[] | null,
  isOrder: false,
  nextId: 0,
  /** The call that reaches the server but whose answer never comes back, once. */
  loseReplyTo: "",
  /** The call that fails before the server does anything. */
  failing: "",
}));

const admin = vi.hoisted(() => {
  const call =
    <A extends unknown[]>(name: string, work: (...args: A) => unknown) =>
    async (...args: A) => {
      if (server.failing === name) throw timeout();
      const answer = work(...args);
      if (server.loseReplyTo === name) {
        server.loseReplyTo = "";
        throw timeout();
      }
      return answer ?? {};
    };
  const edit = () => {
    if (!server.edit) throw http(400, "No open edit");
    return server.edit;
  };
  return {
    order: {
      listChanges: call("listChanges", () => ({ order_changes: server.edit ? [{ status: "pending" }] : [] })),
      retrieve: call("order.retrieve", () => ({
        order: {
          id: "draft_1",
          display_id: 12,
          status: server.isOrder ? "pending" : "draft",
          is_draft_order: !server.isOrder,
          payment_status: "not_paid",
        },
      })),
    },
    draftOrder: {
      create: vi.fn(),
      beginEdit: call("beginEdit", () => {
        if (server.isOrder) throw http(400, "Order draft_1 is not a draft order");
        if (server.edit) throw http(400, "An edit is already open");
        server.edit = [];
      }),
      cancelEdit: call("cancelEdit", () => void (server.edit = null)),
      retrieve: call("retrieve", () => {
        if (server.isOrder) throw http(404, "Order not found");
        return { draft_order: { id: "draft_1", items: [...server.lines], metadata: {} } };
      }),
      addItems: call("addItems", (_id: string, body: { items: CartItem[] }) => {
        edit().push(...body.items.map((item) => ({ ...item, id: `li_${++server.nextId}` })));
      }),
      update: call("update", () => {}),
      confirmEdit: call("confirmEdit", () => {
        server.lines.push(...edit());
        server.edit = null;
      }),
    },
  };
});

vi.mock("@/config/medusa", () => ({ getSdk: () => ({ admin }) }));
vi.mock("@/utils/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  safeStringify: String,
}));
vi.mock("@/utils/storage", () => ({
  default: { getItem: vi.fn(async () => undefined), setItem: vi.fn(async () => {}), removeItem: vi.fn(async () => {}) },
}));
vi.mock("@/hooks/queries/useQueryStore", () => ({ useQueryStore: () => ({ data: undefined }) }));
vi.mock("@/hooks/queries/useQueryShippingOption", () => ({ useQueryShippingOption: () => ({ data: [] }) }));

const item = (variant_id: string): CartItem => ({ variant_id, title: variant_id, quantity: 1, unit_price: 10, metadata: {} });
const cart = () => useCartStore.getState();
const save = () => runHook(useDraftOrder).syncLocalChangesToDraftOrder("draft_1");
const onDraft = () => server.lines.map((line) => line.variant_id);

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(server, { lines: [{ ...item("wine"), id: "li_wine" }], edit: null, isOrder: false, nextId: 0, loseReplyTo: "", failing: "" });
  // A resumed sale with one more bottle scanned.
  cart().adoptDraftOrder({ draftOrderId: "draft_1", items: [item("wine")], metadata: {} });
  cart().setItems([item("wine"), item("cognac")]);
});

describe("saving a cart again after a save that failed midway", () => {
  it.each(["addItems", "confirmEdit"])("has each item once when the answer to %s was lost", async (step) => {
    server.loseReplyTo = step;
    await expect(save()).rejects.toThrow();
    expect(cart().isSynced).toBe(false);

    await save();
    expect(onDraft()).toEqual(["wine", "cognac"]);
    expect(cart().isSynced).toBe(true);
  });

  it("adds nothing when the leftover edit cannot be cancelled", async () => {
    server.loseReplyTo = "addItems";
    await expect(save()).rejects.toThrow();

    server.failing = "cancelEdit";
    await expect(save()).rejects.toThrow();
    expect(server.edit).toHaveLength(1);
    expect(onDraft()).toEqual(["wine"]);
    expect(cart().isSynced).toBe(false);
  });
});

it("names the order when the sale was already saved as one, and starts no second sale", async () => {
  server.isOrder = true;
  await expect(save()).rejects.toThrow("#12");
  expect(admin.draftOrder.create).not.toHaveBeenCalled();
  expect(cart()).toMatchObject({ draftOrderId: "draft_1", isSynced: false });
});
