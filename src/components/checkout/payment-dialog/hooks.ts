import { ORDER_DETAIL_FIELDS } from "@/hooks/queries/useQueryOrder";
import { metadataUpdate } from "@/utils/pos/draft-order/sync";
import { logger, safeStringify } from "@/utils/logger";
import { t } from "@/i18n";
import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useChange } from "@/hooks/utils/useChange";
import { toast } from "sonner";
import { queryClient, queryKeys } from "@/config/query";
import { getSdk } from "@/config/medusa";
import { usePostSaleCash } from "@/hooks/order/usePostSaleCash";
import { useCashTender } from "@/hooks/order/useCashTender";
import { useFieldScanGuard } from "@/hooks/barcode/useFieldScanGuard";
import { playSound } from "@/utils/sounds";
import { usePrinterService } from "@/hooks/printer/usePrinterService";
import { AdminOrder, AdminDraftOrder } from "@medusajs/types";
import { useCartStore } from "@/context/cart";
import { useRegister } from "@/context/register";
import { PaymentMethod } from "@/types/utils";
import { useCheckout } from "../hooks";
import { useQueryStore } from "@/hooks/queries/useQueryStore";
import { useOrderProcessing } from "@/hooks/order/useOrderProcessing";
import { refreshOrdersAfterSale } from "@/utils/orders/refresh";
import { cartLines } from "@/utils/pos/refusal";
import { explainRefusalError } from "@/utils/pos/refusal/live";
import { getBankDetails, getPaymentMethods, getMethodType } from "@/utils/settings/store/metadata";
import { getCashRounding, roundCashAmount } from "@/utils/settings/preferences";
import { setDisplayPayment, showDisplayFailure, showDisplaySuccess } from "@/utils/customer-display/publisher";
import { CreditCard, Banknote, ArrowLeftRight, Landmark } from "lucide-react";
import {
  cashDrawerIssueStaffHintToast,
  handleErrorToast,
  printerIssueStaffHintToast,
} from "@/utils/helpers";

// UI-only keys that must not outlive the draft (sent as "" via metadataUpdate: Medusa merges
// metadata, so a key merely left out survives). payment_method is the cashier's
// selection for resuming a parked sale; the provider that actually settles the order
// is recorded on the payment session, so it has no place in order history.
const DRAFT_ONLY_METADATA_KEYS = ["payment_method"] as const;

const stripDraftOnlyKeys = (
  metadata: Record<string, unknown>
): { metadata: Record<string, unknown>; stripped: boolean } => {
  const cleaned = { ...metadata };
  let stripped = false;
  for (const key of DRAFT_ONLY_METADATA_KEYS) {
    if (key in cleaned) {
      delete cleaned[key];
      stripped = true;
    }
  }
  return { metadata: cleaned, stripped };
};

const iconByType = {
  cash: Banknote,
  card: CreditCard,
  transfer: ArrowLeftRight,
  bank_transfer: Landmark,
} as const;

const usePaymentMethodDisplay = (selectedPaymentMethod?: PaymentMethod) => {
  const { data: store } = useQueryStore();
  return useMemo(() => {
    const methods = getPaymentMethods(store);
    const found = methods.find((m) => m.id === selectedPaymentMethod);
    if (found) {
      const Icon = iconByType[found.icon ?? "card"];
      return { label: found.label, icon: Icon };
    }
    return { label: "Unknown", icon: CreditCard };
  }, [store, selectedPaymentMethod]);
};

const useDraftOrderState = (draftOrderId?: string | null, isOpen?: boolean) => {
  const [draftOrder, setDraftOrder] = useState<AdminDraftOrder | null>(null);
  // Monotonic sequence so a late-resolving fetch can't overwrite a newer result
  // (fetchDraftOrder is also called directly, outside the effect below).
  const fetchSeqRef = useRef(0);

  const fetchDraftOrder = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    if (!draftOrderId) {
      setDraftOrder(null);
      return null;
    }

    try {
      const sdk = getSdk();
      const { draft_order } = await sdk.admin.draftOrder.retrieve(
        draftOrderId,
        {
          fields:
            // display_id, currency, customer and metadata: the receipt preview prints them.
            "display_id,*items,*summary,*region,*sales_channel,*customer,subtotal,discount_total,tax_total,total,currency_code,email,metadata",
        }
      );

      if (seq === fetchSeqRef.current) setDraftOrder(draft_order);
      return draft_order;
    } catch (error) {
      void logger.error(`Failed to fetch draft order: ${safeStringify(error)}`);
      if (seq === fetchSeqRef.current) setDraftOrder(null);
      return null;
    }
  }, [draftOrderId]);

  const shouldLoad = !!draftOrderId && !!isOpen;
  useChange(shouldLoad, () => {
    if (!shouldLoad) setDraftOrder(null);
  });

  useEffect(() => {
    if (!draftOrderId || !isOpen) {
      return;
    }

    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) fetchDraftOrder();
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, draftOrderId, fetchDraftOrder]);

  return { draftOrder, fetchDraftOrder };
};

const useOrderCalculations = (draftOrder: AdminDraftOrder | null) => {
  if (!draftOrder) {
    return {
      subtotal: 0,
      discount: 0,
      tax: 0,
      total: 0,
      itemCount: 0,
    };
  }

  const subtotal = draftOrder.subtotal || 0;
  const discount = draftOrder.discount_total || 0;
  const tax = draftOrder.tax_total || 0;
  const total = draftOrder.total || 0;
  const itemCount =
    draftOrder.items?.reduce((sum, item) => sum + (item.quantity || 0), 0) || 0;

  return { subtotal, discount, tax, total, itemCount };
};

type CompletedSale = { order: AdminOrder; change: number; outstanding: boolean; method?: PaymentMethod };

const usePaymentModal = (
  draftOrderId?: string | null,
  onClose?: () => void,
  isOpen?: boolean
) => {
  const [isProcessing, setIsProcessing] = useState(false);
  // Single-flight guard: a ref (not state) so a double-tap can't convert the draft twice.
  const submissionRef = useRef(false);
  const [showConfirmation, setShowConfirmation] = useState(false);
  // The finished sale the dialog shows until "New sale"; the ref carries it out of the
  // async flow, which also returns an order for an unpaid fallback that just closes.
  const [completed, setCompleted] = useState<CompletedSale | null>(null);
  const succeeded = useRef<Omit<CompletedSale, "change"> | null>(null);
  const [showPayLaterConfirmation, setShowPayLaterConfirmation] =
    useState(false);
  // Draft snapshotted at submit: conversion clears draftOrderId mid-flow, which would blank the dialog.
  const [frozenDraft, setFrozenDraft] = useState<AdminDraftOrder | null>(null);

  const { printOrderReceipt, printHandoffTicket, openCashDrawer, getDefaultPrinter } =
    usePrinterService();
  const clearItems = useCartStore((state) => state.clearItems);
  const setDraftOrderId = useCartStore((state) => state.setDraftOrderId);
  const { selectedPaymentMethod, setPaymentMethod } = useCheckout();
  const { isOpen: registerOpen, session: registerSession } = useRegister();
  // Stamp orders with the active register session so cash reconciliation can
  // attribute them exactly (falls back to the created_at window when absent).
  const registerSessionId = registerOpen ? registerSession?.id : undefined;
  const items = useCartStore((state) => state.items);
  const { record: recordCash } = usePostSaleCash();

  // Get payment method display info
  // The cart's method is reset after a sale; the success screen still names the one used.
  const paymentMethodInfo = usePaymentMethodDisplay(completed?.method ?? selectedPaymentMethod);
  const { data: store } = useQueryStore();
  const methodType = getMethodType(store, selectedPaymentMethod);
  const isCashType = methodType === "cash";

  // Compose sub-hooks
  const { draftOrder: liveDraftOrder, fetchDraftOrder } = useDraftOrderState(
    draftOrderId,
    isOpen
  );
  const draftOrder = frozenDraft ?? liveDraftOrder;
  const calculations = useOrderCalculations(draftOrder);

  // Swedish rounding: cash tenders round to the configured increment (card stays exact);
  // Medusa's total is untouched — the rounded figure drives change + reconciliation metadata.
  const roundingActive =
    isCashType && getCashRounding().enabled;
  const cashTotal = roundingActive
    ? roundCashAmount(calculations.total)
    : calculations.total;

  const {
    customerPaid,
    change,
    canProcessPayment,
    handleCashValueChange,
    handleQuickAmount,
    handleClearBillCounts,
    handleExactAmount,
    resetCashState,
    billCounts,
    quickAmounts,
  } = useCashTender(cashTotal, isCashType);
  // A scan typed into the amount is refused like any other scan while paying.
  const handleCashKeyDown = useFieldScanGuard({
    value: customerPaid,
    onChange: handleCashValueChange,
    onScan: () => {
      handleErrorToast(t("checkout.payment_in_progress"));
      playSound("scanError");
    },
  });
  const { processPaymentCollection, processFulfillment } = useOrderProcessing();

  // The customer display follows the dialog: what is due, and for cash, what was handed over.
  const tendered = isCashType && customerPaid ? parseFloat(customerPaid) || 0 : undefined;
  useEffect(() => {
    if (!isOpen || completed) {
      setDisplayPayment(null);
      return;
    }
    setDisplayPayment({
      method: methodType,
      ...(draftOrder ? { total: calculations.total, amountDue: cashTotal } : {}),
      ...(draftOrder && calculations.tax > 0 ? { vatIncluded: calculations.tax } : {}),
      ...(draftOrder && cashTotal !== calculations.total ? { roundedFrom: calculations.total } : {}),
      ...(tendered !== undefined ? { tendered, change } : {}),
    });
  }, [isOpen, completed, methodType, draftOrder, cashTotal, calculations.tax, calculations.total, tendered, change]);

  // Fire-and-forget: print receipt + open cash drawer after order succeeds.
  // Runs independently so it never blocks the modal from closing.
  const runPostOrderHardware = useCallback(
    (order: AdminOrder, paymentMethod: PaymentMethod | undefined) => {
      const defaultPrinter = getDefaultPrinter();

      if (defaultPrinter && defaultPrinter.autoPrintReceipt !== false) {
        printOrderReceipt(order).catch((printError) => {
          void logger.warn(`Auto-print failed: ${safeStringify(printError)}`);
          toast.error(t("orders.receipt_did_not_print"), {
            description: printerIssueStaffHintToast(defaultPrinter.name),
          });
        });
      }

      // A transfer takes no money, so the paper is the whole transaction: the
      // items travel to the other till on this ticket.
      if (getMethodType(store, paymentMethod) === "transfer") {
        printHandoffTicket(order).catch((ticketError) => {
          void logger.warn(`Hand-off ticket print failed: ${safeStringify(ticketError)}`);
          toast.error(t("handoff.print_error"), {
            description: defaultPrinter
              ? printerIssueStaffHintToast(defaultPrinter.name)
              : t("checkout.no_default_printer"),
          });
        });
      }

      if (defaultPrinter?.openCashDrawer) {
        const type = getMethodType(store, paymentMethod);
        const isCash = type === "cash";
        // Explicitly "card", not "not cash" — a transfer moves no money at the
        // till, so the drawer must stay shut for it.
        const isCard = type === "card" && paymentMethod !== undefined;
        if (
          (isCash && defaultPrinter.openCashDrawerOnCash) ||
          (isCard && defaultPrinter.openCashDrawerOnCard)
        ) {
          openCashDrawer(defaultPrinter).catch((drawerError) => {
            void logger.warn(`Auto cash drawer failed: ${safeStringify(drawerError)}`);
            toast.error(t("checkout.cash_drawer_error_title"), {
              description: cashDrawerIssueStaffHintToast(defaultPrinter.name),
            });
          });
        }
      }
    },
    [store, printOrderReceipt, printHandoffTicket, openCashDrawer, getDefaultPrinter]
  );

  // Clean up after successful order — synchronous-ish: clears cart, resets
  // state, marks the sale for the success screen. Hardware side effects are fire-and-forget.
  const cleanupAfterOrder = useCallback(
    async (
      order: AdminOrder,
      paymentMethod: PaymentMethod | undefined,
      options: { delivered: boolean; successMessage?: string; outstanding?: boolean }
    ): Promise<void> => {
      succeeded.current = { order, outstanding: !!options.outstanding, method: paymentMethod };
      clearItems();
      setDraftOrderId(null);
      refreshOrdersAfterSale(options);
      // The draft is consumed by convertToOrder — drop it from the parked list now,
      // rather than leaving a paid sale sitting there until the next poll.
      void queryClient.invalidateQueries({ queryKey: queryKeys.draftOrders.all });

      resetCashState();
      setPaymentMethod(undefined);

      // The dialog's success screen says it; pay-later also says whether it was delivered.
      if (options.successMessage) toast.success(options.successMessage);
      playSound("sale");

      runPostOrderHardware(order, paymentMethod);
    },
    [
      clearItems,
      setDraftOrderId,
      resetCashState,
      setPaymentMethod,
      runPostOrderHardware,
    ]
  );

  // Main payment processing flow
  const handleProcessPayment =
    useCallback(async (): Promise<AdminOrder | null> => {
      if (submissionRef.current) {
        return null;
      }
      if (!draftOrderId) {
        handleErrorToast(t("checkout.no_order_prepared"));
        playSound("error");
        return null;
      }
      if (!selectedPaymentMethod) {
        handleErrorToast(t("checkout.select_payment_method"));
        playSound("error");
        return null;
      }
      if (!canProcessPayment) {
        playSound("error");
        handleErrorToast(t("checkout.insufficient_cash"));
        return null;
      }

      submissionRef.current = true;
      setFrozenDraft(draftOrder);
      setIsProcessing(true);

      // Tracks whether the draft order has already been consumed by convertToOrder.
      // Used in the catch block to decide whether to close the modal on error.
      let orderConversionDone = false;

      try {
        const sdk = getSdk();

        // Step 1: Patch draft metadata — cash_paid (cash only) and register_session_id
        // (whenever a register is open). Single round-trip when either applies.
        const metadataPatch: Record<string, unknown> = {};
        if (isCashType && customerPaid) {
          metadataPatch.cash_paid = parseFloat(customerPaid) || 0;
        }
        // Stamp the rounded cash actually collected so reconciliation and the
        // receipt use the drawer figure, not the exact (un-rounded) order total.
        if (roundingActive) {
          metadataPatch.cash_collected = roundCashAmount(calculations.total);
        }
        if (registerSessionId) {
          metadataPatch.register_session_id = registerSessionId;
        }
        // Runs even with an empty patch: the draft carries UI-only keys that must be
        // removed before conversion copies its metadata onto the order.
        const { draft_order: preConvert } =
          await sdk.admin.draftOrder.retrieve(draftOrderId!);
        const { metadata: cleanedMetadata, stripped } = stripDraftOnlyKeys(
          (preConvert.metadata || {}) as Record<string, unknown>
        );
        if (stripped || Object.keys(metadataPatch).length > 0) {
          await sdk.admin.draftOrder.update(draftOrderId!, {
            metadata: metadataUpdate(preConvert.metadata, { ...cleanedMetadata, ...metadataPatch }),
          });
        }

        // Step 2: Convert draft → order
        const { order: convertedOrder } = await sdk.admin.draftOrder.convertToOrder(draftOrderId!);

        // CRITICAL: draft is now consumed. Clear the ID immediately so that no
        // subsequent error path can leave a stale draft order ID in state.
        setDraftOrderId(null);
        orderConversionDone = true;

        // Step 3: Fetch full order with expanded payment/fulfillment fields
        const { order } = await sdk.admin.order.retrieve(convertedOrder.id, {
          fields:
            "display_id,*payment_collections,*payment_collections.payments,*summary,*fulfillments,*items,*customer,*sales_channel,*shipping_methods,currency_code",
        });

        // Step 4: Process payment collection
        let finalOrder = order;
        try {
          await processPaymentCollection(order, selectedPaymentMethod);
        } catch (paymentError) {
          // Surface the real backend error so capture failures are diagnosable.
          void logger.error(`processPaymentCollection failed: ${safeStringify(paymentError)}`);
          // Re-fetch the order to check whether payment was captured on the backend
          // despite the frontend error (e.g. empty-body response).
          let paymentWasCaptured = false;
          try {
            const { order: refreshed } = await sdk.admin.order.retrieve(order.id, {
              fields: "payment_status",
            });
            paymentWasCaptured =
              refreshed.payment_status === "captured" ||
              refreshed.payment_status === "authorized";

            if (paymentWasCaptured) {
              const { order: fullRefreshed } = await sdk.admin.order.retrieve(order.id, {
                fields:
                  "display_id,*payment_collections,*payment_collections.payments,*summary,*fulfillments,*items,*customer,*sales_channel,*shipping_methods,currency_code",
              });
              finalOrder = fullRefreshed;
            }
          } catch {
            // ignore — handled below by paymentWasCaptured === false
          }

          if (!paymentWasCaptured) {
            // Medusa guidance: cancelling an order is irreversible, so do NOT
            // cancel on a failed capture. Keep it as a real unpaid/outstanding
            // order — the operator captures payment later from the order's
            // Record Payment flow. Clear the cart since a real order now exists
            // (re-ringing would create a duplicate). Skip fulfillment/complete
            // so the order stays not_fulfilled until it is paid.
            clearItems();
            setDraftOrderId(null);
            resetCashState();
            setPaymentMethod(undefined);
            void queryClient.invalidateQueries({ queryKey: queryKeys.orders.all });
            void queryClient.invalidateQueries({ queryKey: queryKeys.draftOrders.all });
            playSound("error");
            showDisplayFailure(calculations.total);
            toast.warning(
              t("checkout.order_saved_unpaid", { displayId: order.display_id })
            );
            return order;
          }
        }

        // A sale parked before this shift opened keeps its old date, so the shift doesn't load it.
        // The money is taken; nothing here may report the sale as failed.
        if (isCashType) {
          try {
            await recordCash(
              { created_at: preConvert.created_at },
              "payin",
              roundCashAmount(preConvert.total),
              t("register.movement_parked_sale", { id: preConvert.display_id })
            );
          } catch (error) {
            void logger.error(`Parked sale's cash was not logged as a pay-in: ${safeStringify(error)}`);
          }
        }

        // Step 5: Process fulfillment (errors are non-fatal — shows toast but doesn't throw)
        const delivered = await processFulfillment(finalOrder);

        // Step 6: Complete the order (non-fatal)
        try {
          await sdk.admin.order.complete(finalOrder.id, {});
        } catch {
          // non-fatal
        }

        // The receipt must show the sale as paid: the copy above was read before
        // capture, and without its totals or status.
        try {
          const { order: paidOrder } = await sdk.admin.order.retrieve(finalOrder.id, {
            fields: ORDER_DETAIL_FIELDS,
          });
          finalOrder = paidOrder;
        } catch (refetchError) {
          void logger.warn(`Receipt re-read failed; printing from the earlier copy: ${safeStringify(refetchError)}`);
        }

        // Step 7: Clean up and finalize
        await cleanupAfterOrder(finalOrder, selectedPaymentMethod, { delivered });
        return finalOrder;

      } catch (error) {
        playSound("error");
        showDisplayFailure(calculations.total);
        setFrozenDraft(null);
        handleErrorToast(
          (await explainRefusalError(error, cartLines(items))) ??
            (error instanceof Error ? error.message : t("checkout.order_failed"))
        );

        // If the draft was already converted when the error occurred, close the modal
        // so the user can start a fresh checkout. Cart items are preserved.
        if (orderConversionDone) {
          onClose?.();
        }

        return null;
      } finally {
        submissionRef.current = false;
        setIsProcessing(false);
      }
    }, [
      draftOrderId,
      canProcessPayment,
      isCashType,
      roundingActive,
      selectedPaymentMethod,
      customerPaid,
      draftOrder,
      items,
      calculations.total,
      processPaymentCollection,
      processFulfillment,
      recordCash,
      cleanupAfterOrder,
      clearItems,
      resetCashState,
      setPaymentMethod,
      setDraftOrderId,
      registerSessionId,
      onClose,
    ]);

  // Pay later: fulfill but skip capture — the uncaptured order IS the "outstanding" signal,
  // so never cancel on failure and never complete.
  const handleDeliverPayLater =
    useCallback(async (): Promise<AdminOrder | null> => {
      if (submissionRef.current) {
        return null;
      }
      if (!draftOrderId) {
        handleErrorToast(t("checkout.no_order_prepared"));
        playSound("error");
        return null;
      }

      submissionRef.current = true;
      setFrozenDraft(draftOrder);
      setIsProcessing(true);

      // Tracks whether convertToOrder has consumed the draft (controls modal close on error).
      let orderConversionDone = false;

      try {
        const sdk = getSdk();

        // Step 1: Flag the draft as pay-later so the order, receipt and orders
        // list can detect it. Mirrors the cash_paid metadata patch above.
        const { draft_order } =
          await sdk.admin.draftOrder.retrieve(draftOrderId);
        const currentMetadata = (draft_order.metadata || {}) as Record<
          string,
          unknown
        >;
        await sdk.admin.draftOrder.update(draftOrderId, {
          metadata: metadataUpdate(currentMetadata, {
            ...stripDraftOnlyKeys(currentMetadata).metadata,
            pay_later: true,
            ...(selectedPaymentMethod ? { pay_later_method: selectedPaymentMethod } : {}),
            ...(registerSessionId ? { register_session_id: registerSessionId } : {}),
          }),
        });

        // Step 2: Convert draft → order, then clear the id immediately.
        const { order: convertedOrder } =
          await sdk.admin.draftOrder.convertToOrder(draftOrderId);
        setDraftOrderId(null);
        orderConversionDone = true;

        // Step 3: Fetch full order — the "amount due" receipt prints from it, totals included.
        const { order } = await sdk.admin.order.retrieve(convertedOrder.id, {
          fields: ORDER_DETAIL_FIELDS,
        });

        // Step 4: Deliver now (decrements inventory). Skip payment capture and
        // order.complete; do NOT cancel on any failure.
        const delivered = await processFulfillment(order);

        // Step 5: Clean up and finalize with an "outstanding" toast.
        await cleanupAfterOrder(order, selectedPaymentMethod, {
          delivered,
          outstanding: true,
          successMessage: delivered
            ? t("checkout.pay_later_delivered", { displayId: order.display_id })
            : t("checkout.pay_later_not_delivered", { displayId: order.display_id }),
        });
        return order;
      } catch (error) {
        playSound("error");
        showDisplayFailure(calculations.total);
        setFrozenDraft(null);
        handleErrorToast(
          (await explainRefusalError(error, cartLines(items))) ??
            (error instanceof Error ? error.message : t("checkout.order_failed"))
        );

        // Never cancel a pay-later order. If the draft was already converted,
        // close so the cashier can continue; the order is in the orders list.
        if (orderConversionDone) {
          onClose?.();
        }

        return null;
      } finally {
        submissionRef.current = false;
        setIsProcessing(false);
      }
    }, [
      draftOrderId,
      selectedPaymentMethod,
      draftOrder,
      items,
      calculations.total,
      processFulfillment,
      cleanupAfterOrder,
      setDraftOrderId,
      registerSessionId,
      onClose,
    ]);

  // Handle modal close
  const handleClose = useCallback(() => {
    resetCashState();
    setFrozenDraft(null);
    setShowConfirmation(false);
    setShowPayLaterConfirmation(false);
    setCompleted(null);
    succeeded.current = null;
    onClose?.();
  }, [resetCashState, onClose]);

  // A finished sale shows its success screen; anything else that returned an order closes.
  const settle = useCallback(
    (result: AdminOrder | null, changeDue: number) => {
      if (!result) return;
      const success = succeeded.current;
      succeeded.current = null;
      if (success) {
        const changeGiven = Math.max(0, changeDue);
        setCompleted({ ...success, change: changeGiven });
        const paidInCash = getMethodType(store, success.method) === "cash";
        showDisplaySuccess({
          total: paidInCash ? roundCashAmount(success.order.total) : success.order.total,
          outstanding: success.outstanding,
          ...(paidInCash && !success.outstanding ? { change: changeGiven } : {}),
        });
      } else handleClose();
    },
    [handleClose, store]
  );

  // Open the pay-later confirmation dialog.
  const handleDeliverPayLaterClick = useCallback(() => {
    setShowPayLaterConfirmation(true);
  }, []);

  // Confirm pay-later from the confirmation dialog.
  const handleConfirmPayLater = useCallback(async (): Promise<void> => {
    const result = await handleDeliverPayLater();
    if (result) setShowPayLaterConfirmation(false);
    settle(result, 0);
  }, [handleDeliverPayLater, settle]);

  // Handle complete button click
  const handleCompleteClick = useCallback(() => {
    // Cash needs no confirmation — counting the money out is the confirmation.
    // Card confirms the terminal went through, a bank transfer that it arrived;
    // transfer confirms an internal settlement that takes no money at all.
    const needsConfirmation = methodType !== "cash";

    if (needsConfirmation) {
      setShowConfirmation(true);
    } else {
      // Change is read now: the cash state is reset once the sale completes.
      const changeDue = change;
      handleProcessPayment().then((result) => settle(result, changeDue));
    }
  }, [methodType, handleProcessPayment, settle, change]);

  // Handle complete payment with modal close (legacy, kept for backwards compatibility)
  const handleCompletePayment = useCallback(async (): Promise<void> => {
    const result = await handleProcessPayment();
    if (result) {
      handleClose();
    }
  }, [handleProcessPayment, handleClose]);

  // Handle confirmation modal confirm
  const handleConfirmPayment = useCallback(async (): Promise<void> => {
    const result = await handleProcessPayment();
    // Always dismiss the confirmation overlay — on failure handleProcessPayment
    // returns null and closes the parent modal via onClose, which would otherwise
    // leave this sibling dialog orphaned on screen.
    setShowConfirmation(false);
    settle(result, 0);
  }, [handleProcessPayment, settle]);

  return {
    // State
    selectedPaymentMethod,
    customerPaid,
    isProcessing,
    draftOrder,
    showConfirmation,
    showPayLaterConfirmation,
    completed,

    // Calculations
    ...calculations,
    // Cash rounding: amount to collect (rounded) vs the exact total.
    cashDue: cashTotal,
    cashRoundingActive: roundingActive,

    // Computed values
    cartItemsCount: calculations.itemCount,
    canProcessPayment,
    change,
    quickAmounts,
    items,
    paymentMethodInfo,
    isCashPayment: isCashType,
    isBankTransfer: methodType === "bank_transfer",
    hasBankDetails: getBankDetails(store) !== undefined,

    // Functions
    handleCashValueChange,
    handleCashKeyDown,
    handleProcessPayment,
    handleClose,
    handleQuickAmount,
    handleClearBillCounts,
    handleExactAmount,
    handleCompletePayment,
    handleCompleteClick,
    handleConfirmPayment,
    setShowConfirmation,
    handleDeliverPayLater,
    handleDeliverPayLaterClick,
    handleConfirmPayLater,
    setShowPayLaterConfirmation,
    fetchDraftOrder,
    billCounts,
  };
};

export { usePaymentModal };
export type { CompletedSale };
