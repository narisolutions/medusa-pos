import { describe, it, expect } from "vitest";
import type { AdminOrder, AdminStore } from "@medusajs/types";
import type { RegisterSession } from "@/types/register";
import {
  businessDay,
  isStaleSession,
  needsOpenRegister,
  movementTotals,
  computeExpectedCash,
  orderCashContribution,
  needsSessionMovement,
  ordersForSession,
} from "@/utils/pos/register";

const session = (over: Partial<RegisterSession> = {}): RegisterSession =>
  ({
    id: "reg_1",
    status: "open",
    openedAt: "2026-08-01T10:00:00.000Z",
    openingFloat: 100,
    movements: [],
    ...over,
  }) as RegisterSession;

// A store whose cash provider is pp_cash_pos (the POS default mapping).
const store = { metadata: {} } as unknown as AdminStore;

describe("businessDay", () => {
  it("keys a timestamp to its calendar day when the cutoff is midnight", () => {
    expect(businessDay("2026-08-01T13:00:00", 0)).toBe("2026-08-01");
  });

  it("shifts late-night sales back into the previous day", () => {
    // 01:00 with a 04:00 cutoff still belongs to the shift that opened the day before.
    expect(businessDay("2026-08-02T01:00:00", 4)).toBe("2026-08-01");
    expect(businessDay("2026-08-02T05:00:00", 4)).toBe("2026-08-02");
  });
});

describe("isStaleSession", () => {
  it("is false for a session opened on the current business day", () => {
    const now = new Date("2026-08-01T18:00:00");
    expect(isStaleSession(session({ openedAt: "2026-08-01T09:00:00" }), 4, now)).toBe(
      false,
    );
  });

  it("is true once the business day has rolled over", () => {
    const now = new Date("2026-08-02T09:00:00");
    expect(isStaleSession(session({ openedAt: "2026-08-01T09:00:00" }), 4, now)).toBe(
      true,
    );
  });
});

describe("needsOpenRegister", () => {
  const now = new Date("2026-08-02T09:00:00");

  it("prompts when there is no session at all", () => {
    expect(needsOpenRegister(null, 4, now)).toBe(true);
  });

  it("prompts for an open session left over from an earlier day", () => {
    expect(
      needsOpenRegister(session({ openedAt: "2026-08-01T09:00:00" }), 4, now),
    ).toBe(true);
  });

  it("does not prompt for an open session from today", () => {
    expect(
      needsOpenRegister(session({ openedAt: "2026-08-02T08:00:00" }), 4, now),
    ).toBe(false);
  });

  it("stays dormant after closing for the current business day", () => {
    const closedToday = session({
      status: "closed",
      openedAt: "2026-08-02T08:00:00",
    });
    expect(needsOpenRegister(closedToday, 4, now)).toBe(false);
  });

  it("prompts again once a new business day starts", () => {
    const closedYesterday = session({
      status: "closed",
      openedAt: "2026-08-01T08:00:00",
    });
    expect(needsOpenRegister(closedYesterday, 4, now)).toBe(true);
  });
});

describe("movementTotals", () => {
  it("sums pay-ins and drops without float drift", () => {
    const s = session({
      movements: [
        { id: "m1", type: "payin", amount: 0.1 },
        { id: "m2", type: "payin", amount: 0.2 },
      ],
    } as Partial<RegisterSession>);
    expect(movementTotals(s)).toEqual({ payins: 0.3, drops: 0 });
  });

  it("sums pay-ins and drops separately", () => {
    const s = session({
      movements: [
        { id: "m1", type: "payin", amount: 50 },
        { id: "m2", type: "drop", amount: 20 },
        { id: "m3", type: "drop", amount: 30 },
      ],
    } as Partial<RegisterSession>);
    expect(movementTotals(s)).toEqual({ payins: 50, drops: 50 });
  });

  it("returns zeroes with no movements", () => {
    expect(movementTotals(session())).toEqual({ payins: 0, drops: 0 });
  });
});

describe("orderCashContribution", () => {
  it("contributes nothing for a cancelled order", () => {
    const order = {
      status: "canceled",
      total: 100,
      metadata: { cash_collected: 100 },
    } as unknown as AdminOrder;
    expect(orderCashContribution(order, store)).toBe(0);
  });

  it("prefers the rounded cash actually collected over the exact total", () => {
    const order = {
      status: "completed",
      total: 99.97,
      metadata: { cash_collected: 100 },
      payment_collections: [{ payments: [{ provider_id: "pp_cash_pos", amount: 99.97 }] }],
    } as unknown as AdminOrder;
    expect(orderCashContribution(order, store)).toBe(100);
  });

  it("parses a stringified cash_collected", () => {
    const order = {
      status: "completed",
      total: 50,
      metadata: { cash_collected: "45.50" },
      payment_collections: [{ payments: [{ provider_id: "pp_cash_pos", amount: 45.52 }] }],
    } as unknown as AdminOrder;
    expect(orderCashContribution(order, store)).toBe(45.5);
  });

  it("adds cash top-ups after the sale to the stamped sale cash", () => {
    const order = {
      status: "completed",
      total: 108.49,
      metadata: { cash_collected: 100 },
      payment_collections: [
        // Listed out of order: the earliest collection is the sale.
        { created_at: "2026-08-01T12:00:00Z", payments: [{ provider_id: "pp_cash_pos", amount: 8.49, refunds: [{ amount: 3 }] }] },
        { created_at: "2026-08-01T10:00:00Z", payments: [{ provider_id: "pp_cash_pos", amount: 99.97 }] },
      ],
    } as unknown as AdminOrder;
    expect(orderCashContribution(order, store)).toBeCloseTo(100 + 8.49 - 3);
  });

  it("does not count a card top-up as cash", () => {
    const order = {
      status: "completed",
      total: 108.49,
      metadata: { cash_collected: 100 },
      payment_collections: [
        { created_at: "2026-08-01T10:00:00Z", payments: [{ provider_id: "pp_cash_pos", amount: 99.97 }] },
        { created_at: "2026-08-01T12:00:00Z", payments: [{ provider_id: "pp_manual_pos", amount: 8.49 }] },
      ],
    } as unknown as AdminOrder;
    expect(orderCashContribution(order, store)).toBe(100);
  });

  it("ignores a non-numeric cash_collected and falls through", () => {
    const order = {
      status: "completed",
      total: 50,
      metadata: { cash_collected: "" },
      payment_collections: [],
    } as unknown as AdminOrder;
    expect(orderCashContribution(order, store)).toBe(0);
  });
});

describe("computeExpectedCash", () => {
  it("is openingFloat + sales + payins - drops", () => {
    const s = session({
      openingFloat: 100,
      movements: [
        { id: "m1", type: "payin", amount: 25 },
        { id: "m2", type: "drop", amount: 40 },
      ],
    } as Partial<RegisterSession>);

    const orders = [
      {
        status: "completed",
        total: 60,
        metadata: { cash_collected: 60 },
        payment_collections: [{ payments: [{ provider_id: "pp_cash_pos", amount: 60 }] }],
      },
      {
        status: "completed",
        total: 15,
        metadata: { cash_collected: 15 },
        payment_collections: [{ payments: [{ provider_id: "pp_cash_pos", amount: 15 }] }],
      },
    ] as unknown as AdminOrder[];

    // 100 + (60 + 15) + 25 - 40
    expect(computeExpectedCash(s, orders, store)).toBe(160);
  });

  it("is just the float when nothing has happened", () => {
    expect(computeExpectedCash(session({ openingFloat: 75 }), [], store)).toBe(75);
  });

  it("adds up in tetri, so a balanced drawer balances exactly", () => {
    // As floats these sum to 132.26999999999998, and counting 132.27 read as SHORT.
    const orders = [14.99, 5.49, 3, 8.49, 0.1, 0.2].map((total) => ({
      status: "completed",
      total,
      metadata: { cash_collected: total },
      payment_collections: [{ payments: [{ provider_id: "pp_cash_pos", amount: total }] }],
    })) as unknown as AdminOrder[];
    expect(computeExpectedCash(session({ openingFloat: 100 }), orders, store)).toBe(132.27);
  });
});

describe("needsSessionMovement", () => {
  const open = session({ openedAt: "2026-08-01T10:00:00.000Z" });

  it("is true for an order created before the open session", () => {
    expect(needsSessionMovement({ created_at: "2026-07-31T18:00:00.000Z" }, open)).toBe(true);
  });

  it("is false for an order the session already counts", () => {
    expect(needsSessionMovement({ created_at: "2026-08-01T10:30:00.000Z" }, open)).toBe(false);
  });

  it("is false without an open session", () => {
    expect(needsSessionMovement({ created_at: "2026-07-31T18:00:00.000Z" }, null)).toBe(false);
    expect(
      needsSessionMovement({ created_at: "2026-07-31T18:00:00.000Z" }, session({ status: "closed" }))
    ).toBe(false);
  });
});

describe("ordersForSession", () => {
  const stamped = (id: string, sessionId?: string) =>
    ({ id, metadata: sessionId ? { register_session_id: sessionId } : {} }) as unknown as AdminOrder;

  const paidBy = (id: string, provider_id: string, captured_at: string | null = "2026-08-01T11:00:00Z") =>
    ({ id, metadata: {}, payment_collections: [{ payments: [{ provider_id, amount: 50, captured_at }] }] }) as unknown as AdminOrder;
  const ids = (orders: AdminOrder[]) => ordersForSession(orders, session({ id: "s1" }), store).map((o) => o.id);

  it("keeps orders stamped with this session, drops another session's", () => {
    expect(ids([stamped("a", "s1"), stamped("b", "s2")])).toEqual(["a"]);
  });

  it("keeps an unstamped order only when it was paid with a method this store's tills use", () => {
    expect(
      ids([
        paidBy("web, paid online", "pp_flitt_shop"),
        paidBy("web, cash at the till", "pp_cash_pos"),
        paidBy("web, cash never captured", "pp_cash_pos", null),
        stamped("web, unpaid"),
      ])
    ).toEqual(["web, cash at the till"]);
  });
});
