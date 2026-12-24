import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";
import { useDraftOrder } from "@/hooks/draft-order/useDraftOrder";
import { useParkedSales, isGuardError, isSaleSaving, whileSaving } from "@/hooks/draft-order/useParkedSales";
import { findSavedOrder } from "@/utils/pos/draft-order/convert";
import { useCartStore } from "@/context/cart";
import { useRegister } from "@/context/register";
import { useQueryRegion } from "@/hooks/queries/useQueryRegion";
import { useQueryStore } from "@/hooks/queries/useQueryStore";
import { getPaymentMethods } from "@/utils/settings/store/metadata";
import Payments from "@/assets/icons/payments";
import CardIcon from "@/assets/icons/card";
import { ArrowLeftRight, Landmark } from "lucide-react";

import {
  CartItem,
  DraftOrderMetadata,
  PaymentMethod,
} from "@/types/utils";
import { handleErrorToast } from "@/utils/helpers";
import { useTranslation } from "@/i18n";

type PaymentMethodOption = {
  key: string;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
};

// No local assets for the transfers; lucide covers them and is already a dependency.
const iconMap = {
  cash: Payments,
  card: CardIcon,
  transfer: ArrowLeftRight,
  bank_transfer: Landmark,
} as const;

function toPaymentMethodOptions(
  configs: ReturnType<typeof getPaymentMethods>
): PaymentMethodOption[] {
  return configs.map((p) => ({
    key: p.id,
    label: p.label,
    Icon: iconMap[p.icon ?? "card"] ?? CardIcon,
  }));
}

type CheckoutContextValue = {
  items: CartItem[];
  draftOrderId: string | null;
  loading: boolean;
  currency: string;
  isPaymentModalOpen: boolean;
  isPreparingPayment: boolean;
  isPaymentInProgress: () => boolean;
  handleOpenModal: () => Promise<void>;
  handleCloseModal: () => void;
  handleParkSale: (label?: string) => Promise<boolean>;
  handleClearItems: () => Promise<void>;
  handleRemoveItem: (itemId: string) => void;
  handleQuantityChange: (itemId: string, delta: number) => void;
  getTotal: () => number;
  selectedItemId: string | undefined;
  setSelectedItemId: (id: string | undefined) => void;
  draftOrderMetaData: DraftOrderMetadata;
  orderComment: string;
  setOrderComment: (comment: string) => void;
  paymentMethods: PaymentMethodOption[];
  selectedPaymentMethod: PaymentMethod;
  setPaymentMethod: (method: PaymentMethod) => void;
  setItemMetadata: (
    itemId: string,
    metadata: Partial<CartItem["metadata"]>
  ) => void;
  customerEmail: string | null;
  setCustomerEmail: (email: string | null) => void;
  attachCustomerToDraftOrder: (
    customerId: string | null,
    email: string | null
  ) => Promise<void>;
};

const CheckoutContext = createContext<CheckoutContextValue | undefined>(
  undefined
);

// Outside the component: a barcode lookup or an Undo from before Pay was tapped must see it too.
let isPaying = false;

/** True while this sale is being paid; a paid cart is empty, so the next sale can start. */
const isPaymentInProgress = (): boolean =>
  isPaying && useCartStore.getState().items.length > 0;

const useProvideCheckout = (): CheckoutContextValue => {
  const { t } = useTranslation();
  const { data: store } = useQueryStore();
  const paymentMethodOptions = useMemo(
    () => toPaymentMethodOptions(getPaymentMethods(store)),
    [store]
  );
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isPreparingPayment, setIsPreparingPayment] = useState(false);
  useEffect(() => () => void (isPaying = false), []);

  const items = useCartStore((state) => state.items);
  const draftOrderId = useCartStore((state) => state.draftOrderId);
  const updateItemQuantity = useCartStore((state) => state.updateItemQuantity);
  const removeItem = useCartStore((state) => state.removeItem);
  const releaseDraftOrder = useCartStore((state) => state.releaseDraftOrder);
  const getTotalPrice = useCartStore((state) => state.getTotalPrice);
  const setSelectedItemId = useCartStore((state) => state.setSelectedItemId);
  const selectedItemId = useCartStore((state) => state.selectedItemId);
  const setItemMetadata = useCartStore((state) => state.setItemMetadata);
  const metadata = useCartStore((state) => state.metadata);
  const updateMetadata = useCartStore((state) => state.updateMetadata);
  const setItems = useCartStore((state) => state.setItems);
  const setCartMetadata = useCartStore((state) => state.setCartMetadata);

  const {
    isLoading,
    deleteDraftOrder,
    updateDraftOrderCustomer,
  } = useDraftOrder();

  const { data: regionData } = useQueryRegion();
  const defaultRegion = regionData?.defaultRegion;
  const currency =
    defaultRegion?.currency_code?.toUpperCase() ?? "USD";

  const { enabled: registerEnabled, isOpen: registerOpen } = useRegister();
  const { ensureDraftOrderSynced, parkCurrentSale, refuseWhileSaving } = useParkedSales();

  const handleRemoveItem = useCallback(
    (itemId: string) => {
      if (isPaymentInProgress()) return;
      const index = items.findIndex(
        (item: CartItem) => item.variant_id === itemId
      );
      const currentItem = items[index];

      removeItem(itemId);

      toast.success(t("checkout.item_removed", { title: currentItem?.title || "item" }), {
        action: currentItem && {
          label: t("common.undo"),
          onClick: () => {
            if (isPaymentInProgress()) {
              handleErrorToast(t("checkout.payment_in_progress"));
              return;
            }
            // Put the line back where it was, keeping anything scanned since.
            const now = useCartStore.getState().items;
            if (now.some((item) => item.variant_id === itemId)) return;
            setItems([...now.slice(0, index), currentItem, ...now.slice(index)]);
          },
        },
      });
    },
    [items, removeItem, setItems, t]
  );

  const handleQuantityChange = useCallback(
    (itemId: string, delta: number) => {
      // Not only the disabled button: one held down when Pay was tapped keeps repeating.
      if (isPaymentInProgress()) return;
      const currentItem = items.find(
        (item: CartItem) => item.variant_id === itemId
      );

      if (!currentItem) return;

      const newQuantity = currentItem.quantity + delta;

      if (newQuantity <= 0) {
        handleRemoveItem(itemId);
        return;
      }

      try {
        updateItemQuantity(itemId, newQuantity);
      } catch (error) {
        handleErrorToast((error as Error).message);
      }
    },
    [handleRemoveItem, items, updateItemQuantity]
  );

  const handleOpenModal = useCallback(async () => {
    if (useCartStore.getState().items.length === 0 || refuseWhileSaving()) return;
    try {
      if (registerEnabled && !registerOpen) {
        handleErrorToast(t("checkout.register_closed"));
        return;
      }

      if (!metadata.payment_method) {
        handleErrorToast(t("checkout.select_payment_method"));
        return;
      }

      // Shared with park, so both paths apply the same create-or-sync guards.
      isPaying = true;
      setIsPreparingPayment(true);
      await ensureDraftOrderSynced();
      if (useCartStore.getState().items.length === 0) throw new Error(t("checkout.cart_emptied"));

      setIsPaymentModalOpen(true);
    } catch (error) {
      isPaying = false;
      if (isGuardError(error)) return;
      handleErrorToast(t("checkout.failed_to_prepare_checkout", { error: (error as Error).message }));
    } finally {
      setIsPreparingPayment(false);
    }
  }, [
    ensureDraftOrderSynced,
    refuseWhileSaving,
    metadata.payment_method,
    registerEnabled,
    registerOpen,
    t,
  ]);

  const handleCloseModal = useCallback(() => {
    isPaying = false;
    setIsPaymentModalOpen(false);
  }, []);

  const handleParkSale = useCallback(
    (label?: string) => parkCurrentSale(label),
    [parkCurrentSale]
  );

  const handleClearItems = useCallback(async () => {
    if (refuseWhileSaving()) return;
    const snapshotItems = items;
    const snapshotMetadata = metadata;
    // Detached before the delete, so the next customer's items are not tied to this draft.
    releaseDraftOrder();

    toast.success(t("checkout.cart_cleared"), {
      action: {
        label: t("common.undo"),
        onClick: () => {
          // The draft is being deleted, so Undo restores a fresh sale; only into an empty cart.
          if (useCartStore.getState().items.length > 0) return;
          setItems(snapshotItems);
          setCartMetadata(snapshotMetadata);
        },
      },
    });

    if (draftOrderId) {
      try {
        await deleteDraftOrder(draftOrderId);
      } catch {
        // Already an order: no draft is left behind, and the order stays in Orders.
        const isOrder = await findSavedOrder(draftOrderId).catch(() => null);
        if (!isOrder) toast.error(t("parked.discard_failed"));
      }
    }
  }, [refuseWhileSaving, releaseDraftOrder, deleteDraftOrder, draftOrderId, items, metadata, setItems, setCartMetadata, t]);

  const getTotal = useCallback(() => getTotalPrice(), [getTotalPrice]);

  const setOrderComment = useCallback(
    (comment: string) => {
      updateMetadata({ order_comment: comment });
    },
    [updateMetadata]
  );

  const setPaymentMethod = useCallback(
    (method: PaymentMethod) => {
      updateMetadata({ payment_method: method });
    },
    [updateMetadata]
  );


  const customerEmail = (metadata as Record<string, unknown>)
    .customer_email as string | null | undefined;

  const setCustomerEmail = useCallback(
    (email: string | null) => {
      updateMetadata({
        customer_email: email || undefined,
      } as Partial<DraftOrderMetadata>);
    },
    [updateMetadata]
  );

  const attachCustomerToDraftOrder = useCallback(
    async (customerId: string | null, email: string | null) => {
      if (isSaleSaving()) throw new Error(t("parked.still_saving"));
      try {
        updateMetadata({
          customer_email: email || undefined,
          customer_id: customerId || undefined,
        } as Partial<DraftOrderMetadata>);

        if (draftOrderId) {
          await whileSaving(() => updateDraftOrderCustomer(draftOrderId, customerId, email));
        }
      } catch (error) {
        updateMetadata({
          customer_email: undefined,
          customer_id: undefined,
        } as Partial<DraftOrderMetadata>);
        throw error;
      }
    },
    [draftOrderId, updateMetadata, updateDraftOrderCustomer, t]
  );

  return useMemo(
    () => ({
      items,
      draftOrderId,
      loading: isLoading,
      currency,
      isPaymentModalOpen,
      isPreparingPayment,
      isPaymentInProgress,
      handleOpenModal,
      handleCloseModal,
      handleParkSale,
      handleClearItems,
      handleRemoveItem,
      handleQuantityChange,
      getTotal,
      selectedItemId,
      setSelectedItemId,
      draftOrderMetaData: metadata,
      orderComment: metadata.order_comment || "",
      setOrderComment,
      paymentMethods: paymentMethodOptions,
      selectedPaymentMethod: metadata.payment_method as PaymentMethod,
      setPaymentMethod,
      setItemMetadata,
      customerEmail: customerEmail || null,
      setCustomerEmail,
      attachCustomerToDraftOrder,
    }),
    [
      draftOrderId,
      metadata,
      customerEmail,
      currency,
      handleClearItems,
      handleCloseModal,
      handleParkSale,
      handleOpenModal,
      handleQuantityChange,
      handleRemoveItem,
      getTotal,
      isLoading,
      isPaymentModalOpen,
      isPreparingPayment,
      items,
      selectedItemId,
      setOrderComment,
      setPaymentMethod,
      setSelectedItemId,
      setItemMetadata,
      setCustomerEmail,
      attachCustomerToDraftOrder,
      paymentMethodOptions,
    ]
  );
};

const CheckoutProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  const value = useProvideCheckout();

  return React.createElement(CheckoutContext.Provider, { value }, children);
};

const useCheckout = (): CheckoutContextValue => {
  const context = useContext(CheckoutContext);
  if (!context) {
    throw new Error("useCheckout must be used within a CheckoutProvider");
  }

  return context;
};

export { CheckoutProvider, useCheckout };
