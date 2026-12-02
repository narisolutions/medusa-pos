import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AdminProduct } from "@medusajs/types";
import { useDraftOrder } from "./useDraftOrder";
import { useCartStore } from "@/context/cart";
import { useRegister } from "@/context/register";
import { useSalesChannel } from "@/context/sales-channel";
import { useQueryRegion } from "@/hooks/queries/useQueryRegion";
import { useQueryStore } from "@/hooks/queries/useQueryStore";
import { fetchProducts } from "@/hooks/queries/useQueryProducts";
import { getGuestCustomerEmail, getPaymentMethods } from "@/utils/settings/store/metadata";
import { queryKeys } from "@/config/query";
import {
  availabilityFromProducts,
  reconcileStock,
  mapDraftOrderItemsToCartItems,
  buildCartMetadataFromDraft,
  StockWarning,
} from "@/utils/pos/draft-order";
import { handleErrorToast } from "@/utils/helpers";
import { useTranslation } from "@/i18n";
import { logger, safeStringify } from "@/utils/logger";
import { ROUTES } from "@/router/routes";

/** Thrown when a guard has already told the operator what is wrong — do not toast again. */
class GuardError extends Error {
  readonly handled = true;
}

const isGuardError = (error: unknown): boolean =>
  !!(error as { handled?: boolean } | null)?.handled;

// Saves still running, on any screen: the cashier can leave checkout while one is.
let savesRunning = 0;

const isSaleSaving = (): boolean => savesRunning > 0;

const whileSaving = async <T>(save: () => Promise<T>): Promise<T> => {
  savesRunning += 1;
  try {
    return await save();
  } finally {
    savesRunning -= 1;
  }
};

/**
 * Park / resume / discard, shared by the checkout page and the parked-sales page.
 *
 * The parked page renders outside CheckoutProvider and cannot use useCheckout(), so the
 * guards live here — duplicating them in both places would let them drift apart.
 */
const useParkedSales = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const {
    createDraftOrder,
    syncLocalChangesToDraftOrder,
    deleteDraftOrder,
    fetchDraftOrder,
    isLoading,
  } = useDraftOrder();

  const items = useCartStore((state) => state.items);
  const draftOrderId = useCartStore((state) => state.draftOrderId);
  const metadata = useCartStore((state) => state.metadata);
  const isSynced = useCartStore((state) => state.isSynced);
  const updateMetadata = useCartStore((state) => state.updateMetadata);
  const adoptDraftOrder = useCartStore((state) => state.adoptDraftOrder);
  const releaseDraftOrder = useCartStore((state) => state.releaseDraftOrder);

  const { data: store } = useQueryStore();
  const { data: regionData } = useQueryRegion();
  const defaultRegion = regionData?.defaultRegion;
  const salesChannelId = useSalesChannel((state) => state.salesChannelId);
  const { enabled: registerEnabled, isOpen: registerOpen } = useRegister();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.draftOrders.all });
  }, [queryClient]);

  /** Tells the cashier to wait while the current sale is being saved, as it would lose its draft. */
  const refuseWhileSaving = useCallback((): boolean => {
    if (!isSaleSaving()) return false;
    handleErrorToast(t("parked.still_saving"));
    return true;
  }, [t]);

  /** Navigates to the store setting that unblocks draft creation. */
  const goToGuestEmailSetting = useCallback(() => {
    navigate(ROUTES.settingsSection("store"), { state: { setting: "guest-email" } });
  }, [navigate]);

  /** True when a draft can be created — it needs an email we can resolve. */
  const canCreateDraftOrder = useCallback((): boolean => {
    if (draftOrderId) return true;
    const customerEmail = metadata.customer_email as string | undefined;
    const customerId = metadata.customer_id as string | null | undefined;
    return !!(customerEmail || customerId || getGuestCustomerEmail(store));
  }, [draftOrderId, metadata, store]);

  const syncUntilCurrent = useCallback(
    async (targetId: string): Promise<void> => {
      // Again for as long as the cart changes during a pass, or the change would go unpaid.
      do {
        await syncLocalChangesToDraftOrder(targetId);
      } while (
        !useCartStore.getState().isSynced &&
        useCartStore.getState().draftOrderId === targetId
      );
    },
    [syncLocalChangesToDraftOrder]
  );

  /**
   * Creates the draft if needed and pushes local changes to it. Shared by park and
   * payment so both paths apply the same guards. Returns the draft id.
   */
  const createOrSyncDraft = useCallback(async (): Promise<string> => {
    if (isSynced && draftOrderId) return draftOrderId;

    if (draftOrderId) {
      await syncUntilCurrent(draftOrderId);
      return draftOrderId;
    }

    if (!defaultRegion || !salesChannelId) {
      handleErrorToast(t("checkout.region_channel_missing"));
      throw new GuardError(t("checkout.region_channel_missing"));
    }

    const customerEmail = metadata.customer_email as string | undefined;
    const customerId = metadata.customer_id as string | null | undefined;
    const countryCode =
      defaultRegion.countries?.[0]?.iso_2 ??
      defaultRegion.countries?.[0]?.iso_3 ??
      undefined;

    if (!canCreateDraftOrder()) {
      toast.error(t("checkout.guest_email_not_configured"), {
        action: {
          label: t("common.go_to_store_settings"),
          onClick: goToGuestEmailSetting,
        },
        actionButtonStyle: {
          backgroundColor: "var(--error-text)",
          color: "var(--error-bg)",
        },
      });
      throw new GuardError(t("checkout.guest_email_not_configured"));
    }

    const newDraftOrderId = await createDraftOrder(
      defaultRegion.id,
      salesChannelId,
      customerEmail,
      customerId,
      countryCode
    );

    await syncUntilCurrent(newDraftOrderId);
    return newDraftOrderId;
  }, [
    isSynced,
    draftOrderId,
    syncUntilCurrent,
    defaultRegion,
    salesChannelId,
    metadata,
    canCreateDraftOrder,
    createDraftOrder,
    goToGuestEmailSetting,
    t,
  ]);

  const ensureDraftOrderSynced = useCallback(
    (): Promise<string> => whileSaving(createOrSyncDraft),
    [createOrSyncDraft]
  );

  /**
   * Saves the cart to its draft and detaches it, freeing the till.
   *
   * On failure the cart stays bound and dirty on purpose — losing a rung-up sale to a
   * network blip is worse than making the cashier retry.
   */
  const parkCurrentSale = useCallback(
    async (label?: string): Promise<boolean> => {
      if (items.length === 0) {
        handleErrorToast(t("checkout.park_empty_cart"));
        return false;
      }

      if (registerEnabled && !registerOpen) {
        handleErrorToast(t("checkout.register_closed"));
        return false;
      }

      if (refuseWhileSaving()) return false;

      try {
        // Always written, so clearing the field (or "park without a name" on a sale that
        // already had one) actually removes it. Set before the sync so the existing
        // metadata diff carries it — no extra round trip.
        const trimmed = label?.trim();
        updateMetadata({ park_label: trimmed || undefined });

        await ensureDraftOrderSynced();
        releaseDraftOrder();
        invalidate();

        toast.success(t("checkout.parked_toast"), {
          action: {
            label: t("checkout.view_parked_action"),
            onClick: () => navigate(ROUTES.parked),
          },
        });

        return true;
      } catch (error) {
        if (!isGuardError(error)) {
          handleErrorToast(
            t("checkout.park_failed", { error: (error as Error).message })
          );
        }
        return false;
      }
    },
    [
      items.length,
      registerEnabled,
      registerOpen,
      refuseWhileSaving,
      updateMetadata,
      ensureDraftOrderSynced,
      releaseDraftOrder,
      invalidate,
      navigate,
      t,
    ]
  );

  /** Live availability for the resumed lines; null when it could not be read. */
  const readAvailability = useCallback(async (): Promise<Map<string, number> | null> => {
    if (!salesChannelId) return null;

    try {
      const products = await queryClient.fetchQuery<AdminProduct[]>({
        queryKey: queryKeys.products.list(salesChannelId),
        queryFn: () => fetchProducts(salesChannelId),
        // Always fresh: stock may have moved in the minutes the sale sat parked.
        staleTime: 0,
      });
      return availabilityFromProducts(products);
    } catch (error) {
      void logger.warn(`Stock read on resume failed: ${safeStringify(error)}`);
      return null;
    }
  }, [queryClient, salesChannelId]);

  const warnAboutStock = useCallback(
    (warnings: StockWarning[]) => {
      if (warnings.length === 0) return;

      const shown = warnings.slice(0, 3).map((warning) =>
        warning.status === "unavailable"
          ? t("parked.stock_unavailable_item", { title: warning.title })
          : t("parked.stock_changed_item", {
              title: warning.title,
              available: warning.available,
              requested: warning.requested,
            })
      );

      if (warnings.length > shown.length) {
        shown.push(t("parked.stock_changed_more", { value: warnings.length - shown.length }));
      }

      toast.warning(t("parked.stock_changed_title"), {
        description: shown.join("\n"),
        duration: 10000,
      });
    },
    [t]
  );

  /**
   * Loads a parked sale into the cart. The caller is responsible for dealing with a
   * non-empty cart first (park it or discard it).
   */
  const resumeParkedSale = useCallback(
    async (targetId: string): Promise<boolean> => {
      if (refuseWhileSaving()) return false;

      let draftOrder;
      try {
        draftOrder = await fetchDraftOrder(targetId);
      } catch (error) {
        // Offline or a server error: the sale is still parked, so say what actually failed.
        handleErrorToast(error);
        return false;
      }

      // Paid or deleted on another till. Leave this cart alone.
      if (!draftOrder) {
        handleErrorToast(t("parked.gone_message"));
        invalidate();
        return false;
      }

      const lines = mapDraftOrderItemsToCartItems(draftOrder);
      const availability = await readAvailability();
      const { items: reconciled, warnings } = availability
        ? reconcileStock(lines, availability)
        : { items: lines, warnings: [] };

      // Started while this one loaded, perhaps already being paid; it must not be replaced.
      if (useCartStore.getState().items.length > 0) {
        handleErrorToast(t("parked.resume_interrupted"));
        return false;
      }

      adoptDraftOrder({
        draftOrderId: targetId,
        items: reconciled,
        metadata: buildCartMetadataFromDraft(
          draftOrder,
          undefined,
          getPaymentMethods(store).map((method) => method.id),
          getGuestCustomerEmail(store)
        ),
      });

      invalidate();
      navigate(ROUTES.checkout);
      toast.success(t("parked.resumed_toast"));
      if (availability) warnAboutStock(warnings);
      else toast.warning(t("parked.stock_check_failed"));

      return true;
    },
    [
      refuseWhileSaving,
      fetchDraftOrder,
      readAvailability,
      adoptDraftOrder,
      invalidate,
      navigate,
      warnAboutStock,
      store,
      t,
    ]
  );

  const discardParkedSale = useCallback(
    async (targetId: string): Promise<void> => {
      if (refuseWhileSaving()) return;
      try {
        await deleteDraftOrder(targetId);
      } catch {
        toast.error(t("parked.discard_failed"));
        return;
      }
      invalidate();
      toast.success(t("parked.discarded_toast"));
    },
    [refuseWhileSaving, deleteDraftOrder, invalidate, t]
  );

  return {
    isLoading,
    canCreateDraftOrder,
    ensureDraftOrderSynced,
    refuseWhileSaving,
    parkCurrentSale,
    resumeParkedSale,
    discardParkedSale,
  };
};

export { useParkedSales, isGuardError, isSaleSaving, whileSaving };
