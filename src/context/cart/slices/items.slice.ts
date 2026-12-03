import { StateCreator } from "zustand";
import { AdminProductVariant } from "@medusajs/types";
import {
  CartItem,
  AddItemResult,
  OrderDiscount,
  DraftOrderMetadata,
} from "@/types/utils";
import {
  buildItemMetadata,
  resolveSelectedItemId,
  DEFAULT_CART_METADATA,
  getVariantUnitPrice,
  variantHasPrice,
  getVariantAvailableQuantity,
} from "@/utils/pos/cart";
import { applyDiscountToUnitPrice } from "@/utils/pos/pricing";
import { t } from "@/i18n";
import { lineName } from "@/utils/pos/refusal";

export interface AdoptDraftOrderPayload {
  draftOrderId: string;
  items: CartItem[];
  metadata: DraftOrderMetadata;
}

export interface CartItemsSlice {
  items: CartItem[];
  itemQuantity: number | null;
  pendingItemDiscount: OrderDiscount | null;
  pendingItemComment: string | null;
  selectedItemId: string | undefined;
  draftOrderId: string | null;
  setSelectedItemId: (id: string | undefined) => void;
  setItemQuantity: (quantity: number | null) => void;
  setPendingItemDiscount: (discount: OrderDiscount | null) => void;
  setPendingItemComment: (comment: string | null) => void;
  setItems: (items: CartItem[]) => void;
  setDraftOrderId: (id: string | null) => void;
  addItem: (variant: AdminProductVariant) => AddItemResult;
  updateItemQuantity: (itemId: string, quantity: number) => void;
  removeItem: (itemId: string) => void;
  clearItems: () => void;
  adoptDraftOrder: (payload: AdoptDraftOrderPayload) => void;
  releaseDraftOrder: () => void;
  getDraftOrderId: () => string | null;
}

export const createCartItemsSlice: StateCreator<
  CartItemsSlice,
  [],
  [],
  CartItemsSlice
> = (set, get) => ({
  items: [],
  itemQuantity: null,
  pendingItemDiscount: null,
  pendingItemComment: null,
  selectedItemId: undefined,
  draftOrderId: null,

  setSelectedItemId: (id: string | undefined) => {
    set((state) =>
      state.selectedItemId === id ? state : { selectedItemId: id }
    );
  },

  setItemQuantity: (quantity: number | null) => {
    set({ itemQuantity: quantity });
  },

  setPendingItemDiscount: (discount: OrderDiscount | null) => {
    set({ pendingItemDiscount: discount });
  },

  setPendingItemComment: (comment: string | null) => {
    set({ pendingItemComment: comment });
  },

  setItems: (items: CartItem[]) => {
    set((state) => {
      const nextSelected = resolveSelectedItemId(items, [
        state.selectedItemId,
      ]);

      if (state.items === items && state.selectedItemId === nextSelected) {
        return state;
      }

      return {
        items,
        selectedItemId: nextSelected,
      };
    });
  },

  setDraftOrderId: (draftOrderId: string | null) => {
    set({ draftOrderId });
  },

  addItem: (variant: AdminProductVariant): AddItemResult => {
    const { items, itemQuantity, pendingItemDiscount, pendingItemComment } = get();
    const availableQty = getVariantAvailableQuantity(variant);

    // Without a price in the till's currency the line would sell for 0, and Medusa accepts it.
    if (!variantHasPrice(variant)) {
      return {
        success: false,
        action: 'no_price',
        quantityAdded: 0,
        message: t("checkout.refusal.no_price", {
          names: lineName({ title: variant.title, productTitle: variant.product?.title, quantity: 1 }),
        }),
      };
    }

    // Check if product is out of stock only when inventory quantity is explicitly provided.
    if (availableQty === 0) {
      return {
        success: false,
        action: 'out_of_stock',
        quantityAdded: 0,
        message: t("checkout.out_of_stock"),
      };
    }

    const qtyToAdd = itemQuantity && itemQuantity > 0 ? itemQuantity : 1;
    const existingItemIndex = items.findIndex(
      (item) => item.variant_id === variant.id
    );

    // Check if trying to add more than available stock
    if (existingItemIndex >= 0) {
      const existingItem = items[existingItemIndex];
      const newTotalQty = existingItem.quantity + qtyToAdd;

      if (typeof availableQty === "number" && newTotalQty > availableQty) {
        return {
          success: false,
          action: 'insufficient_stock',
          quantityAdded: 0,
          message: t("checkout.only_more_available", { value: availableQty - existingItem.quantity }),
        };
      }
    } else {
      // New item - check if requested quantity exceeds stock
      if (typeof availableQty === "number" && qtyToAdd > availableQty) {
        return {
          success: false,
          action: 'insufficient_stock',
          quantityAdded: 0,
          message: t("checkout.only_available", { value: availableQty }),
        };
      }
    }

    let updatedItems: CartItem[];
    let action: 'added' | 'increased';

    if (existingItemIndex >= 0) {
      action = 'increased';
      updatedItems = items.map((item, index) =>
        index === existingItemIndex
          ? { ...item, quantity: item.quantity + qtyToAdd }
          : item
      );
    } else {
      action = 'added';
      const metadata = buildItemMetadata(variant) as Record<string, unknown>;

      let unitPrice = getVariantUnitPrice(variant);

      if (pendingItemDiscount && pendingItemDiscount.value > 0) {
        const originalUnitPrice = unitPrice;
        metadata.original_unit_price = originalUnitPrice;
        metadata.item_discount = pendingItemDiscount;
        unitPrice = applyDiscountToUnitPrice(pendingItemDiscount, originalUnitPrice);
      }

      if (pendingItemComment) {
        metadata.comment = pendingItemComment;
      }

      const newItem: CartItem = {
        variant_id: variant.id,
        quantity: qtyToAdd,
        unit_price: unitPrice,
        title:
          variant.title === "Default variant"
            ? variant.product?.title
            : variant.title || "-",
        metadata,
      };
      updatedItems = [...items, newItem];
    }

    set((state) => {
      const nextSelected = resolveSelectedItemId(updatedItems, [
        state.selectedItemId,
        variant.id,
      ]);

      return {
        items: updatedItems,
        selectedItemId: nextSelected,
        itemQuantity: null,
        pendingItemDiscount: null,
        pendingItemComment: null,
      };
    });

    return {
      success: true,
      action,
      quantityAdded: qtyToAdd,
    };
  },

  updateItemQuantity: (itemId: string, quantity: number) => {
    const currentItem = get().items.find((item) => item.variant_id === itemId);
    
    if (!currentItem) return;

    // Check stock availability. A resumed sale can legitimately hold more than is now
    // available, so only block increases — decreasing towards a valid quantity must work.
    const availableQuantity = currentItem.metadata?.available_quantity as number | undefined;

    if (
      typeof availableQuantity === "number" &&
      quantity > availableQuantity &&
      quantity > currentItem.quantity
    ) {
      // Return early and let caller know the update failed
      throw new Error(t("checkout.only_available", { value: availableQuantity }));
    }

    set((state) => {
      const updatedItems = state.items
        .map((item) =>
          item.variant_id === itemId ? { ...item, quantity } : item
        )
        .filter((item) => item.quantity > 0);

      const nextSelected = resolveSelectedItemId(updatedItems, [itemId]);

      return {
        items: updatedItems,
        selectedItemId: nextSelected,
      };
    });
  },

  removeItem: (itemId: string) => {
    set((state) => {
      const updatedItems = state.items.filter(
        (item) => item.variant_id !== itemId
      );

      const nextSelected = resolveSelectedItemId(updatedItems, [
        state.selectedItemId === itemId ? undefined : state.selectedItemId,
      ]);

      return {
        items: updatedItems,
        selectedItemId: nextSelected,
      };
    });
  },

  clearItems: () => {
    set((state) => {
      if (
        state.items.length === 0 &&
        state.selectedItemId === undefined &&
        state.pendingItemDiscount === null &&
        state.pendingItemComment === null
      ) {
        return state;
      }

      return {
        items: [],
        selectedItemId: undefined,
        pendingItemDiscount: null,
        pendingItemComment: null,
        metadata: { ...DEFAULT_CART_METADATA },
      };
    });
  },

  // Bind and fill in one write. Split across two mutations this would persist draft A's
  // id against draft B's items, and the next sync would rewrite the wrong draft.
  adoptDraftOrder: ({ draftOrderId, items, metadata }: AdoptDraftOrderPayload) => {
    set(() => ({
      draftOrderId,
      items,
      metadata,
      selectedItemId: resolveSelectedItemId(items, []),
      itemQuantity: null,
      pendingItemDiscount: null,
      pendingItemComment: null,
    }));
  },

  releaseDraftOrder: () => {
    set(() => ({
      draftOrderId: null,
      items: [],
      metadata: { ...DEFAULT_CART_METADATA },
      selectedItemId: undefined,
      itemQuantity: null,
      pendingItemDiscount: null,
      pendingItemComment: null,
    }));
  },

  getDraftOrderId: () => {
    const { draftOrderId } = get();
    return draftOrderId;
  },
});
