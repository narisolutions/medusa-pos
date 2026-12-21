import { describe, it, expect } from "vitest";
import type { AdminOrder, AdminStore } from "@medusajs/types";
import type { CashMovement, RegisterSession } from "@/types/register";
import { computeExpectedCash, needsSessionMovement, ordersForSession } from "@/utils/pos/register";
import { buildSessionReport, REPORT_TENDERS } from "@/utils/pos/register/report";

const store = {
  metadata: {
    pos: {
      payment_methods: [
        { id: "pp_cash_pos", label: "Cash", enabled: true, type: "cash" },
        { id: "pp_manual_pos", label: "Card", enabled: true, type: "card" },
        { id: "pp_banktransfer_pos", label: "Bank transfer", enabled: true, type: "bank_transfer" },
        { id: "pp_transfer_pos", label: "Transfer", enabled: true, type: "transfer" },
      ],
    },
  },
} as unknown as AdminStore;

const movement = (type: CashMovement["type"], amount: number): CashMovement => ({
  id: `mov_${type}_${amount}`,
  type,
  amount,
  reason: "test",
  at: "2026-10-28T12:00:00.000Z",
});

const session = (movements: CashMovement[] = []): RegisterSession => ({
  id: "reg_1",
  status: "open",
  openedAt: "2026-10-28T09:00:00.000Z",
  openingFloat: 50,
  movements,
});

type Payment = { provider_id: string; amount: number; refunds?: { amount: number }[] };

const order = (
  payments: Payment[],
  over: Partial<{ status: string; total: number; metadata: Record<string, unknown> }> = {}
) =>
  ({
    status: "completed",
    total: payments.reduce((sum, p) => sum + p.amount, 0),
    metadata: {},
    payment_collections: [{ created_at: "2026-10-28T10:00:00Z", payments }],
    ...over,
  }) as unknown as AdminOrder;

describe("buildSessionReport", () => {
  it("prints every tender, zeros included, for an empty session", () => {
    const report = buildSessionReport(session(), [], store);
    expect(Object.keys(report.tenders)).toEqual(REPORT_TENDERS);
    for (const tender of REPORT_TENDERS) expect(report.tenders[tender]).toEqual({ count: 0, amount: 0 });
    expect(report.cash).toEqual({ openingFloat: 50, cashSales: 0, cashRefunds: 0, payins: 0, drops: 0, expected: 50 });
    expect(report.sales).toBe(0);
  });

  it("counts and sums payments per tender, a split sale in each tender it used", () => {
    const report = buildSessionReport(
      session(),
      [
        order([{ provider_id: "pp_cash_pos", amount: 14.99 }]),
        order([{ provider_id: "pp_manual_pos", amount: 30 }]),
        order([
          { provider_id: "pp_cash_pos", amount: 5.49 },
          { provider_id: "pp_manual_pos", amount: 10 },
        ]),
        order([{ provider_id: "pp_banktransfer_pos", amount: 150 }]),
        order([{ provider_id: "pp_transfer_pos", amount: 20 }]),
      ],
      store
    );
    expect(report.tenders.cash).toEqual({ count: 2, amount: 20.48 });
    expect(report.tenders.card).toEqual({ count: 2, amount: 40 });
    expect(report.tenders.bank_transfer).toEqual({ count: 1, amount: 150 });
    expect(report.tenders.transfer).toEqual({ count: 1, amount: 20 });
    expect(report.sales).toBe(5);
  });

  it("splits refunds into cash and other, and nets cash refunds out of the drawer", () => {
    const report = buildSessionReport(
      session(),
      [
        order([{ provider_id: "pp_cash_pos", amount: 40, refunds: [{ amount: 12 }] }]),
        order([{ provider_id: "pp_manual_pos", amount: 30, refunds: [{ amount: 5 }, { amount: 2.5 }] }]),
      ],
      store
    );
    expect(report.refunds.cash).toEqual({ count: 1, amount: 12 });
    expect(report.refunds.other).toEqual({ count: 2, amount: 7.5 });
    expect(report.cash.cashSales).toBe(40);
    expect(report.cash.cashRefunds).toBe(12);
    expect(report.cash.expected).toBe(78);
  });

  it("uses the rounded cash collected in the drawer block, the captured amount in the tender line", () => {
    const report = buildSessionReport(
      session(),
      [order([{ provider_id: "pp_cash_pos", amount: 99.97 }], { metadata: { cash_collected: 100 } })],
      store
    );
    expect(report.cash.cashSales).toBe(100);
    expect(report.tenders.cash.amount).toBe(99.97);
  });

  it("counts a pay-later order with nothing captured as unpaid, not as a tender", () => {
    const report = buildSessionReport(
      session(),
      [order([], { total: 300, metadata: { pay_later: true, pay_later_method: "pp_banktransfer_pos" } })],
      store
    );
    expect(report.unpaid).toEqual({ count: 1, amount: 300 });
    expect(report.tenders.bank_transfer).toEqual({ count: 0, amount: 0 });
  });

  it("counts cancelled orders apart and keeps their payments out", () => {
    const report = buildSessionReport(
      session(),
      [order([{ provider_id: "pp_cash_pos", amount: 25 }], { status: "canceled" })],
      store
    );
    expect(report.cancelled).toBe(1);
    expect(report.sales).toBe(0);
    expect(report.tenders.cash.count).toBe(0);
  });

  it("files a pp_system_default capture under the method chosen at checkout", () => {
    const marked = {
      status: "completed",
      total: 60,
      metadata: {},
      payment_collections: [
        {
          payments: [{ provider_id: "pp_system_default", amount: 60 }],
          payment_sessions: [{ provider_id: "pp_banktransfer_pos" }],
        },
      ],
    } as unknown as AdminOrder;
    const report = buildSessionReport(session(), [marked], store);
    expect(report.tenders.bank_transfer).toEqual({ count: 1, amount: 60 });
  });

  it("counts movements, no-sales included, and no-sales move no cash", () => {
    const report = buildSessionReport(
      session([movement("payin", 10), movement("drop", 100), movement("no_sale", 0), movement("no_sale", 0)]),
      [],
      store
    );
    expect(report.movements).toEqual({
      payins: { count: 1, amount: 10 },
      drops: { count: 1, amount: 100 },
      noSales: 2,
    });
    expect(report.cash.expected).toBe(50 + 10 - 100);
  });

  it("agrees with computeExpectedCash to the tetri", () => {
    const s = session([movement("payin", 0.1), movement("drop", 0.2)]);
    const orders = [
      order([{ provider_id: "pp_cash_pos", amount: 14.99 }]),
      order([{ provider_id: "pp_cash_pos", amount: 5.49, refunds: [{ amount: 0.07 }] }]),
      order([{ provider_id: "pp_manual_pos", amount: 3 }]),
    ];
    expect(buildSessionReport(s, orders, store).cash.expected).toBe(computeExpectedCash(s, orders, store));
  });
});

describe("the drawer and the report, from the same orders", () => {
  const store = {
    metadata: {
      pos: {
        payment_methods: [
          { id: "pp_cash_pos", label: "Cash", type: "cash", enabled: true },
          { id: "pp_card_pos", label: "Card", type: "card", enabled: true },
        ],
      },
    },
  } as unknown as AdminStore;

  const session: RegisterSession = {
    id: "s_today",
    status: "open",
    openedAt: "2026-12-21T06:00:00Z",
    openingFloat: 100,
    movements: [],
  };

  const at = "2026-12-21T09:00:00Z";
  const pay = (provider_id: string, over: object = {}) => ({ provider_id, amount: 50, captured_at: at, refunds: [], ...over });
  const collection = (payments: object[], sessions: string[] = []) => ({
    created_at: at,
    payments,
    payment_sessions: sessions.map((provider_id) => ({ provider_id })),
  });
  const order = (collections: object[], metadata: object = { register_session_id: "s_today" }, over: object = {}) =>
    ({ status: "pending", total: 50, created_at: at, metadata, payment_collections: collections, ...over }) as unknown as AdminOrder;
  const WEB = {};

  /** The shift as both reports see it; they must always agree on the drawer. */
  const figures = (orders: AdminOrder[], shift = session) => {
    const own = ordersForSession(orders, shift, store);
    const report = buildSessionReport(shift, own, store);
    expect(report.cash.expected).toBe(computeExpectedCash(shift, own, store));
    const { cash, card } = report.tenders;
    return {
      expected: report.cash.expected,
      sales: report.sales,
      cash: cash.amount,
      card: card.amount,
      unpaid: report.unpaid.amount,
    };
  };

  const untouched = { expected: 100, sales: 0, cash: 0, card: 0, unpaid: 0 };
  const unpaidSale = { expected: 100, sales: 1, cash: 0, card: 0, unpaid: 50 };

  describe("a sale whose payment never went through", () => {
    it("is unpaid, not cash in the drawer, when the cash was never captured", () => {
      expect(figures([order([collection([pay("pp_cash_pos", { captured_at: null })])])])).toEqual(unpaidSale);
    });

    it("is unpaid when only an attempt to pay cash is on record", () => {
      expect(figures([order([collection([], ["pp_cash_pos"])])])).toEqual(unpaidSale);
    });

    it("is unpaid even with the rounded cash already stamped on it", () => {
      const stamped = { register_session_id: "s_today", cash_collected: 50 };
      expect(figures([order([collection([pay("pp_cash_pos", { captured_at: null })])], stamped)])).toEqual(unpaidSale);
    });

    it("is a card sale once paid by card, whatever cash stamp the failed attempt left", () => {
      const stamped = { register_session_id: "s_today", cash_collected: 50 };
      const failedThenCard = [collection([pay("pp_cash_pos", { captured_at: null }), pay("pp_card_pos")])];
      expect(figures([order(failedThenCard, stamped)])).toEqual({ expected: 100, sales: 1, cash: 0, card: 50, unpaid: 0 });
    });

    it("counts once when paid in cash later", () => {
      const failedThenCash = [collection([pay("pp_cash_pos", { captured_at: null }), pay("pp_cash_pos")])];
      expect(figures([order(failedThenCash)])).toEqual({ expected: 150, sales: 1, cash: 50, card: 0, unpaid: 0 });
    });

    it("is not unpaid when there was nothing to pay", () => {
      expect(figures([order([], undefined, { total: 0 })])).toEqual({ ...untouched, sales: 1 });
    });
  });

  describe("cash that did go through", () => {
    it("counts when Medusa only authorized it and the till finished the sale as paid", () => {
      const authorized = [collection([pay("pp_cash_pos", { captured_at: null })])];
      expect(figures([order(authorized, undefined, { status: "completed" })])).toEqual({
        expected: 150,
        sales: 1,
        cash: 50,
        card: 0,
        unpaid: 0,
      });
    });

    it("is unpaid on a delivered pay-later order, which the backend completes before it is paid", () => {
      const authorized = [collection([pay("pp_cash_pos", { captured_at: null })])];
      const payLater = { register_session_id: "s_today", pay_later: true };
      expect(figures([order(authorized, payLater, { status: "completed" })])).toEqual(unpaidSale);
    });

    it("does not count a failed attempt on a sale that was finished by card", () => {
      const failedThenCard = [collection([pay("pp_cash_pos", { captured_at: null }), pay("pp_card_pos")])];
      expect(figures([order(failedThenCard, undefined, { status: "completed" })])).toEqual({
        expected: 100,
        sales: 1,
        cash: 0,
        card: 50,
        unpaid: 0,
      });
    });

    it("counts when Medusa filed it under its system provider", () => {
      expect(figures([order([collection([pay("pp_system_default")], ["pp_cash_pos"])])])).toEqual({
        expected: 150,
        sales: 1,
        cash: 50,
        card: 0,
        unpaid: 0,
      });
    });

    it("counts the rounded amount once when an edit replaced the first collection", () => {
      const stamped = { register_session_id: "s_today", cash_collected: 50 };
      const replaced = [
        { created_at: "2026-12-21T08:00:00Z", status: "canceled", payments: [] },
        collection([pay("pp_cash_pos", { amount: 49.98 })]),
      ];
      expect(figures([order(replaced, stamped)]).expected).toBe(150);
    });
  });

  describe("a card payment Medusa authorized but never captured", () => {
    const authorized = [collection([pay("pp_card_pos", { captured_at: null })])];

    it("counts when the till finished the sale as paid", () => {
      expect(figures([order(authorized, undefined, { status: "completed" })])).toEqual({
        expected: 100,
        sales: 1,
        cash: 0,
        card: 50,
        unpaid: 0,
      });
    });

    it("is unpaid while the sale is still open", () => {
      expect(figures([order(authorized)])).toEqual(unpaidSale);
    });
  });

  describe("cash filed under Medusa's fallback provider, with cash rounding on", () => {
    const fallback = [collection([pay("pp_system_default", { amount: 49.98 })], ["pp_system_default"])];

    it("counts the rounded cash the till stamped, as nothing else says it was cash", () => {
      const stamped = { register_session_id: "s_today", cash_collected: 50 };
      expect(figures([order(fallback, stamped)]).expected).toBe(150);
    });

    it("counts it on a web order too: only a till stamps cash", () => {
      expect(figures([order(fallback, { cash_collected: 50 })]).expected).toBe(150);
      expect(figures([order(fallback, WEB)])).toEqual(untouched);
    });

    it("does not take a card for cash when the attempt on record names the card", () => {
      const card = [collection([pay("pp_system_default", { amount: 49.98 })], ["pp_card_pos"])];
      const stamped = { register_session_id: "s_today", cash_collected: 50 };
      expect(figures([order(card, stamped)]).expected).toBe(100);
    });

    // Accepted: the records of these two sales are identical, and lost cash is the likelier one.
    it("cannot tell a failed cash attempt later paid by card through the same fallback", () => {
      const stampLeftByFailedCash = { register_session_id: "s_today", cash_collected: 50 };
      const paidByCard = fallback;
      expect(figures([order(paidByCard, stampLeftByFailedCash)]).expected).toBe(150);
    });
  });

  describe("a web shop's order", () => {
    it("is not the till's, paid online or not at all", () => {
      expect(figures([order([collection([pay("pp_flitt_shop")])], WEB)])).toEqual(untouched);
      expect(figures([order([], WEB)])).toEqual(untouched);
    });

    it("counts the cash a till took for it", () => {
      expect(figures([order([collection([pay("pp_cash_pos")])], WEB)])).toEqual({
        expected: 150,
        sales: 1,
        cash: 50,
        card: 0,
        unpaid: 0,
      });
    });

    it("counts only the till's part when the rest was paid online", () => {
      const both = [
        { ...collection([pay("pp_flitt_shop")]), created_at: "2026-12-21T07:00:00Z" },
        collection([pay("pp_cash_pos", { amount: 8 })]),
      ];
      expect(figures([order(both, WEB)])).toEqual({ expected: 108, sales: 1, cash: 8, card: 0, unpaid: 0 });
    });
  });

  describe("a sale parked before the shift opened", () => {
    it("ends where it started when its cash comes in and goes back out in one shift", () => {
      const parked = { created_at: "2026-12-20T17:00:00Z" };
      expect(needsSessionMovement(parked, session)).toBe(true);
      const movement = (type: "payin" | "drop") => ({ id: type, type, amount: 50, reason: "", at });
      expect(figures([], { ...session, movements: [movement("payin")] }).expected).toBe(150);
      expect(figures([], { ...session, movements: [movement("payin"), movement("drop")] }).expected).toBe(100);
    });
  });
});
