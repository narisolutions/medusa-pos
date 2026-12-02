import { beforeAll, afterAll, expect, it, vi } from "vitest";
import type { AdminProductVariant } from "@medusajs/types";
import { useCartStore } from "@/context/cart";
import { setLocale } from "@/i18n";

vi.mock("@/utils/storage", () => ({
  default: { getItem: vi.fn(async () => undefined), setItem: vi.fn(async () => {}), removeItem: vi.fn(async () => {}) },
}));

const variant = (stock: number) =>
  ({
    id: "v1",
    title: "Saperavi",
    manage_inventory: true,
    inventory_quantity: stock,
    calculated_price: { calculated_amount: 20 },
  }) as unknown as AdminProductVariant;

beforeAll(() => setLocale("ka"));
afterAll(() => setLocale("en"));

it("gives stock refusals in the till's language", () => {
  const cart = () => useCartStore.getState();
  expect(cart().addItem(variant(0)).message).toBe("გაყიდულია");

  cart().setItemQuantity(3);
  expect(cart().addItem(variant(2)).message).toBe("მარაგშია მხოლოდ 2");

  cart().setItemQuantity(null);
  cart().addItem(variant(1));
  expect(cart().addItem(variant(1)).message).toBe("მარაგში დარჩენილია კიდევ მხოლოდ 0");
});
