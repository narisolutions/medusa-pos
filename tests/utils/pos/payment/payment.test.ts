import { describe, it, expect } from "vitest";
import { setLocale } from "@/i18n";
import { AdminOrder, AdminStore } from "@medusajs/types";
import {
  allocateRefund,
  defaultRefundPayment,
  getOrderChosenProviderId,
  getOrderPaymentMethodType,
  getOrderSaleTotal,
  getPaymentMethodLabel,
  providerDisplayName,
  groupProvidersForTill,
  paymentsCovering,
  type RefundablePayment,
} from "@/utils/pos/payment";
import { ORDER_DETAIL_FIELDS } from "@/hooks/queries/useQueryOrder";

const payment = (id: string, refundable: number): RefundablePayment => ({
  id,
  captured: refundable,
  refunded: 0,
  refundable,
});

describe("allocateRefund", () => {
  it("refunds from a single payment when one covers it", () => {
    expect(allocateRefund([payment("p5", 5), payment("p10", 10)], 8)).toEqual([
      { id: "p10", amount: 8 },
    ]);
  });

  it("spans payments, largest first, when none covers it alone", () => {
    expect(allocateRefund([payment("p5", 5), payment("p10", 10)], 12)).toEqual([
      { id: "p10", amount: 10 },
      { id: "p5", amount: 2 },
    ]);
  });

  it("returns null when the payments cannot cover the amount", () => {
    expect(allocateRefund([payment("p5", 5)], 5.01)).toBeNull();
    expect(allocateRefund([], 1)).toBeNull();
  });

  it("works in cents, so float amounts add up exactly", () => {
    expect(allocateRefund([payment("a", 0.1), payment("b", 0.2)], 0.3)).toEqual([
      { id: "b", amount: 0.2 },
      { id: "a", amount: 0.1 },
    ]);
  });
});

describe("paymentsCovering and defaultRefundPayment", () => {
  const card = payment("card_3.49", 3.49);
  const cash = payment("cash_5.49", 5.49);

  it("lists only the payments that can refund the whole amount alone", () => {
    expect(paymentsCovering([card, cash], 5.49)).toEqual([cash]);
    expect(paymentsCovering([card, cash], 3)).toEqual([card, cash]);
    expect(paymentsCovering([card, cash], 6)).toEqual([]);
  });

  it("suggests the payment for exactly that amount, else the most recent", () => {
    expect(defaultRefundPayment([card, cash], 3.49)).toBe(card);
    expect(defaultRefundPayment([card, cash], 3)).toBe(cash);
    expect(defaultRefundPayment([], 3)).toBeUndefined();
  });
});

describe("getPaymentMethodLabel", () => {
  const store = {
    metadata: { pos: { payment_methods: [{ id: "pp_cash_pos", label: "Cash", enabled: true }] } },
  } as never;

  it("uses the configured label, matched case-insensitively", () => {
    expect(getPaymentMethodLabel(store, "PP_CASH_POS")).toBe("Cash");
  });

  it("names Medusa's system fallback instead of showing its id", () => {
    expect(getPaymentMethodLabel(store, "pp_system_default")).toBe("Other");
  });

  it("names a provider the till doesn't configure from its id, never showing the id", () => {
    expect(getPaymentMethodLabel(store, "pp_flitt_wineland")).toBe("Flitt");
    expect(getPaymentMethodLabel(store, "pp_bog_wineland")).toBe("BOG");
    expect(getPaymentMethodLabel(store, "pp_banktransfer_pos")).toBe("Bank transfer");
    expect(getPaymentMethodLabel(store, "pp_stripe_stripe")).toBe("Stripe");
    expect(getPaymentMethodLabel(store, "pp_mystery")).toBe("Mystery");
    expect(getPaymentMethodLabel(store, undefined)).toBe("");
  });

  it("reads multi-word and odd ids without losing them", () => {
    expect(providerDisplayName("pp_pay-pal-express_web")).toBe("Pay Pal Express");
    expect(providerDisplayName("pp_paypal_web")).toBe("PayPal");
    expect(providerDisplayName("pp_")).toBe("pp_");
    expect(providerDisplayName("custom")).toBe("Custom");
  });
});

describe("getOrderChosenProviderId", () => {
  const order = (fields: Record<string, unknown>) => fields as unknown as AdminOrder;
  const paidWith = (provider_id: string) => ({ payment_collections: [{ payments: [{ provider_id }] }] });

  it("shows the method chosen for an unpaid pay-later order", () => {
    expect(getOrderChosenProviderId(order({ metadata: { pay_later_method: "pp_banktransfer_pos" } }))).toBe(
      "pp_banktransfer_pos"
    );
  });

  it("prefers the provider that actually paid", () => {
    const paid = order({ ...paidWith("pp_tbc_pos"), metadata: { pay_later_method: "pp_banktransfer_pos" } });
    expect(getOrderChosenProviderId(paid)).toBe("pp_tbc_pos");
  });

  it("never makes an unpaid cash order behave as cash", () => {
    const store = { metadata: {} } as unknown as AdminStore;
    const unpaid = order({ metadata: { pay_later_method: "pp_cash_pos" } });
    expect(getOrderChosenProviderId(unpaid)).toBe("pp_cash_pos");
    expect(getOrderPaymentMethodType(unpaid, store)).toBe("card");
  });
});

describe("groupProvidersForTill", () => {
  it("puts the till's own providers first and the web shop's and platforms' after, each sorted", () => {
    expect(
      groupProvidersForTill([
        "pp_bog_wineland",
        "pp_tbc_pos",
        "pp_banktransfer_pos",
        "pp_system_default",
        "pp_bolt_delivery",
        "pp_cash_pos",
        "pp_cash_pos",
      ])
    ).toEqual({
      till: ["pp_banktransfer_pos", "pp_cash_pos", "pp_system_default", "pp_tbc_pos"],
      other: ["pp_bog_wineland", "pp_bolt_delivery"],
    });
  });
});

describe("payment names on a till in another language", () => {
  it("translates the bank transfer the till doesn't configure", async () => {
    await setLocale("ka");
    try {
      expect(providerDisplayName("pp_banktransfer_pos")).toBe("საბანკო გადარიცხვა");
    } finally {
      await setLocale("en");
    }
  });
});

describe("getOrderSaleTotal", () => {
  // As Medusa answers: the summary's own figures only cover the last change to the order.
  const order = (total: number, refunds: number, beforeLast: number, last: number) =>
    ({
      total,
      credit_line_total: refunds,
      summary: { original_order_total: beforeLast, credit_line_total: last },
    }) as unknown as AdminOrder;

  it.each([
    ["never refunded", order(6.49, 0, 6.49, 0), 6.49],
    ["refunded once", order(5.49, 1, 6.49, 1), 6.49],
    ["refunded twice", order(4.49, 2, 5.49, 1), 6.49],
    ["refunded three times", order(14, 6, 15, 1), 20],
    ["refunded in full", order(0, 3, 3, 3), 3],
    ["refunded, then changed", order(8, 2, 8, 0), 10],
  ])("is what an order %s was sold for", (_name, refunded, sold) => {
    expect(getOrderSaleTotal(refunded)).toBe(sold);
  });

  it("adds refunds up in cents", () => {
    expect(getOrderSaleTotal(order(0, 0.3, 0.2, 0.2))).toBe(0.3);
  });

  it("reads an order that carries no refund figures", () => {
    expect(getOrderSaleTotal({ total: 5, summary: { original_order_total: 5 } } as unknown as AdminOrder)).toBe(5);
    expect(getOrderSaleTotal({ total: 5 } as unknown as AdminOrder)).toBe(5);
  });

  it("gets the refund figures with the order page's request", () => {
    expect(ORDER_DETAIL_FIELDS.split(",")).toEqual(expect.arrayContaining(["credit_line_total", "*summary"]));
  });
});
