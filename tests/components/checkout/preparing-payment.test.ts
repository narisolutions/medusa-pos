import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CartActions from "@/components/checkout/cart-actions";
import CartItems from "@/components/checkout/cart-items";
import { t } from "@/i18n";

const checkout = vi.hoisted(() => ({ isPreparingPayment: false }));

vi.mock("@/components/checkout/hooks", () => ({
  useCheckout: () => ({
    items: [{ variant_id: "v1", title: "Wine", quantity: 2, unit_price: 10, metadata: { variant_sku: "W" } }],
    loading: false,
    currency: "GEL",
    paymentMethods: [{ key: "pp_cash_pos", label: "Cash", Icon: () => null }],
    ...checkout,
  }),
}));
vi.mock("@/utils/storage", () => ({
  default: { getItem: vi.fn(async () => undefined), setItem: vi.fn(async () => {}), removeItem: vi.fn(async () => {}) },
}));
vi.mock("@/context/register", () => ({ useRegister: () => ({ isOpen: true }) }));
vi.mock("@/components/checkout/cart-actions/discount-dialog", () => ({ default: () => null }));
vi.mock("@/components/checkout/cart-actions/comment-dialog", () => ({ default: () => null }));
vi.mock("@/components/checkout/cart-actions/quantity-dialog", () => ({ default: () => null }));
vi.mock("@/components/checkout/cart-actions/customer-dialog", () => ({ default: () => null }));
vi.mock("@/components/checkout/cart-actions/park-dialog", () => ({ default: () => null }));
vi.mock("@/components/register/no-sale-dialog", () => ({ default: () => null }));
vi.mock("@/components/base/product-picker/variant-dialog", () => ({ default: () => null }));

/** The buttons of one part of the screen as [its text and label, whether it is disabled]. */
const buttons = (html: string) =>
  [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].map(
    ([, attributes, content]) =>
      [`${/aria-label="([^"]*)"/.exec(attributes)?.[1] ?? ""} ${content.replace(/<[^>]*>/g, "")}`, / disabled=""/.test(attributes)] as const
  );
const disabled = (html: string, label: string) => {
  const found = buttons(html).find(([text]) => text.includes(label));
  if (!found) throw new Error(`No button "${label}"`);
  return found[1];
};

beforeEach(() => void (checkout.isPreparingPayment = false));

describe("the cart while payment is being prepared", () => {
  const rows = () => renderToString(createElement(CartItems, { lastAdded: null }));
  const actions = () => renderToString(createElement(CartActions));

  it("turns off quantity and remove on every line", () => {
    expect(buttons(rows()).map(([, off]) => off)).toEqual([false, false, false]);
    checkout.isPreparingPayment = true;
    expect(buttons(rows()).map(([, off]) => off)).toEqual([true, true, true]);
  });

  it.each(["quantity_button", "discount_button", "comment_button", "customer_button", "park_button", "clear_cart_button"])(
    "turns off %s, whose window would stay open under the payment",
    (key) => {
      expect(disabled(actions(), t(`checkout.${key}`))).toBe(false);
      checkout.isPreparingPayment = true;
      expect(disabled(actions(), t(`checkout.${key}`))).toBe(true);
    }
  );

  it("keeps the payment method as it was when Payment was tapped", () => {
    expect(disabled(actions(), "Cash")).toBe(false);
    checkout.isPreparingPayment = true;
    expect(disabled(actions(), "Cash")).toBe(true);
  });
});
