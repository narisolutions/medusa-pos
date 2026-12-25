import { expect, it, vi } from "vitest";
import type { AdminOrder } from "@medusajs/types";
import { useActivityEvents } from "@/components/order/activity/hooks";
import { runHook } from "../../../run-hook";

vi.mock("@/hooks/queries/useQueryOrderChanges", () => ({ useQueryOrderChanges: () => ({ data: [] }) }));
vi.mock("@/hooks/queries/useQueryStore", () => ({ useQueryStore: () => ({ data: undefined }) }));

const SOLD = "2026-12-24T12:57:43.238Z";
const DELIVERED = "2026-12-24T12:57:45.166Z";
const REFUNDED = "2026-12-24T13:51:21.650Z";

type Fulfillment = { id: string; packed_at?: string; shipped_at?: string; delivered_at?: string | null; provider?: { id: string } };

const timesOf = (type: string, fulfillments: Fulfillment[], order: Partial<AdminOrder> = {}) => {
  const events = runHook(() =>
    useActivityEvents({
      id: "order_1",
      currency_code: "gel",
      created_at: SOLD,
      updated_at: REFUNDED,
      fulfillment_status: "delivered",
      fulfillments,
      ...order,
    } as unknown as AdminOrder)
  );
  return events.filter((event) => event.type === type).map((event) => event.timestamp);
};

it("shows when the order was delivered, not its last refund or payment", () => {
  expect(timesOf("delivered", [{ id: "ful_1", packed_at: SOLD, delivered_at: DELIVERED }])).toEqual([DELIVERED]);
});

it("shows when a pick-up was collected", () => {
  const pickup = { id: "ful_1", delivered_at: DELIVERED, provider: { id: "int_internal" } };
  expect(timesOf("marked_picked_up", [pickup])).toEqual([DELIVERED]);
  expect(timesOf("delivered", [pickup])).toEqual([]);
});

it("gives each delivery its own time, newest first", () => {
  const exchanged = "2026-12-24T13:20:07.971Z";
  expect(
    timesOf("delivered", [
      { id: "ful_1", delivered_at: DELIVERED },
      { id: "ful_2", delivered_at: exchanged },
    ])
  ).toEqual([exchanged, DELIVERED]);
});

it("shows a delivery while the rest of the order still waits", () => {
  const fulfillments = [{ id: "ful_1", delivered_at: DELIVERED }, { id: "ful_2", delivered_at: null }];
  expect(timesOf("delivered", fulfillments, { fulfillment_status: "partially_delivered" })).toEqual([DELIVERED]);
});

it("shows no delivery for goods not handed over", () => {
  expect(timesOf("delivered", [{ id: "ful_1", packed_at: SOLD, delivered_at: null }], { fulfillment_status: "fulfilled" })).toEqual([]);
});
