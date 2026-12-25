import { useState, useMemo, useCallback, useRef } from "react";
import { AdminOrder } from "@medusajs/types";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/config/query";
import { getSdk } from "@/config/medusa";
import { useTranslation } from "@/i18n";
import { useQueryStore } from "@/hooks/queries/useQueryStore";
import { useOrderProcessing } from "@/hooks/order/useOrderProcessing";
import { useCashTender } from "@/hooks/order/useCashTender";
import { useChange } from "@/hooks/utils/useChange";
import { useFieldScanGuard } from "@/hooks/barcode/useFieldScanGuard";
import { playSound } from "@/utils/sounds";
import { usePostSaleCash } from "@/hooks/order/usePostSaleCash";
import { settleOutstanding } from "@/utils/pos/order-processing";
import { toNumber } from "@/utils/pos/pricing";
import { getMethodType, getPaymentMethods } from "@/utils/settings/store/metadata";
import { getOrderChosenProviderId, getPaymentMethodLabel } from "@/utils/pos/payment";
import { formatPrice, handleErrorToast, isUnanswered, printerIssueStaffHintToast } from "@/utils/helpers";
import { getCashRounding, roundCashAmount } from "@/utils/settings/preferences";
import { logger, safeStringify } from "@/utils/logger";
import { usePrinterService } from "@/hooks/printer/usePrinterService";
import { ORDER_DETAIL_FIELDS } from "@/hooks/queries/useQueryOrder";

/** What the cashier confirmed, kept while the server hasn't said whether it was paid. */
type PaymentAttempt = {
  orderId: string;
  providerId: string;
  isTopUp: boolean;
  isCash: boolean;
  cashDue: number;
  tendered: number;
  changeDue: number;
  rounded: boolean;
};

/** Whether a payment whose answer was lost was taken after all. */
const checkPaid = async ({ orderId, isTopUp }: PaymentAttempt): Promise<"paid" | "unpaid" | "unknown"> => {
  try {
    const { order } = await getSdk().admin.order.retrieve(orderId, { fields: "id,payment_status,*summary" });
    const paid = isTopUp
      ? toNumber(order.summary?.pending_difference) <= 0
      : order.payment_status === "captured" || order.payment_status === "authorized";
    return paid ? "paid" : "unpaid";
  } catch (error) {
    void logger.warn(`Could not check whether the order was paid: ${safeStringify(error)}`);
    return "unknown";
  }
};

// "Record payment" dialog: captures an outstanding payment on an existing (pay-later)
// order and completes it once both paid and fulfilled.
export const useRecordPayment = (order: AdminOrder, isOpen: boolean, onClose?: () => void) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data: store } = useQueryStore();
  const { processPaymentCollection } = useOrderProcessing();
  const { record: recordCash, openDrawer, isCashBlocked } = usePostSaleCash();
  const { printOrderReceipt, getDefaultPrinter } = usePrinterService();

  const [isProcessing, setIsProcessing] = useState(false);
  // A ref, not state, so a double tap can't take the payment twice.
  const submissionRef = useRef(false);
  const unansweredRef = useRef<PaymentAttempt | null>(null);

  const methods = useMemo(() => getPaymentMethods(store), [store]);

  // Default to the method the order was rung up with (intended provider), else first enabled.
  const [selectedMethod, setSelectedMethod] = useState<string>(
    () => getOrderChosenProviderId(order) ?? methods[0]?.id ?? ""
  );

  // A top-up after an added item or exchange: the first collection is the paid
  // sale, and only the difference is owed — processPaymentCollection would pick the wrong one.
  const isTopUp = (order.payment_collections ?? []).some((c) => c.status === "completed");
  const total = isTopUp
    ? toNumber(order.summary?.pending_difference)
    : order.summary?.accounting_total ?? order.total ?? 0;
  const currency = order.currency_code;

  // Cash is counted as at checkout: what was handed over, and the change. Cash
  // rounds to the configured step; the order's own total is left as it is.
  const isCashSelected = !!selectedMethod && getMethodType(store, selectedMethod) === "cash";
  const cashRoundingActive = isCashSelected && getCashRounding().enabled;
  const cashDue = cashRoundingActive ? roundCashAmount(toNumber(total)) : toNumber(total);
  const tender = useCashTender(cashDue, isCashSelected);
  useChange(isOpen, () => isOpen && tender.markPrefilled());
  const handleCashKeyDown = useFieldScanGuard({
    value: tender.customerPaid,
    onChange: tender.handleCashValueChange,
    onScan: () => {
      handleErrorToast(t("orders.scan_not_amount"));
      playSound("scanError");
    },
  });

  const handleConfirm = useCallback(async () => {
    if (submissionRef.current) return;

    const canTakePayment = () => {
      if (!selectedMethod) {
        handleErrorToast(t("checkout.select_payment_method"));
        return false;
      }
      if (isCashSelected && isCashBlocked) {
        handleErrorToast(t("checkout.register_closed"));
        return false;
      }
      return !isCashSelected || tender.canProcessPayment;
    };

    // The page can move on to another order while this hook stays.
    const unanswered = unansweredRef.current?.orderId === order.id ? unansweredRef.current : null;
    if (!unanswered && !canTakePayment()) return;

    submissionRef.current = true;
    setIsProcessing(true);
    try {
      const sdk = getSdk();
      // Read now: the dialog closes when the payment is through.
      let attempt: PaymentAttempt = {
        orderId: order.id,
        providerId: selectedMethod,
        isTopUp,
        isCash: isCashSelected,
        cashDue,
        tendered: parseFloat(tender.customerPaid) || 0,
        changeDue: tender.change,
        rounded: cashRoundingActive,
      };

      let outcome = unanswered ? await checkPaid(unanswered) : "unpaid";
      if (unanswered && outcome === "paid") attempt = unanswered;
      if (outcome === "unpaid") {
        if (unanswered && !canTakePayment()) return;
        // Capture the outstanding amount with the chosen provider.
        try {
          if (isTopUp) await settleOutstanding(order.id, selectedMethod);
          else await processPaymentCollection(order, selectedMethod);
        } catch (error) {
          if (!isUnanswered(error)) throw error;
          unansweredRef.current = attempt;
          outcome = await checkPaid(attempt);
          if (outcome === "unpaid") throw error;
        }
      }
      if (outcome === "unknown") {
        handleErrorToast(t("orders.record_payment_unconfirmed"));
        return;
      }
      unansweredRef.current = null;
      const { isCash, changeDue } = attempt;

      if (isCash) {
        // What was handed over, on the order, so the receipt prints it and the change.
        // Not on a top-up: the receipt's figures are the first sale's.
        if (!attempt.isTopUp) {
          try {
            await sdk.admin.order.update(order.id, {
              metadata: {
                ...(order.metadata ?? {}),
                cash_paid: attempt.tendered,
                ...(attempt.rounded ? { cash_collected: attempt.cashDue } : {}),
              },
            });
          } catch (metadataError) {
            void logger.warn(`Cash tendered was not saved on the order: ${safeStringify(metadataError)}`);
          }
        }
        openDrawer();
        try {
          await recordCash(
            order,
            "payin",
            attempt.cashDue,
            t("orders.post_sale.movement_payment", { id: order.display_id })
          );
        } catch (cashError) {
          // The money is taken; this must not report the payment as failed.
          void logger.error(`Recorded payment's cash was not logged in the register: ${safeStringify(cashError)}`);
          toast.error(t("orders.payment_cash_not_logged", { amount: formatPrice(attempt.cashDue, currency || "") }));
        }
      }

      // Delivered + now paid → complete (skip if backend auto-completed; non-fatal).
      const isFulfilled =
        order.fulfillment_status === "fulfilled" ||
        order.fulfillment_status === "shipped" ||
        order.fulfillment_status === "delivered";
      if (isFulfilled && order.status !== "completed") {
        try {
          await sdk.admin.order.complete(order.id, {});
        } catch {
          // non-fatal
        }
      }

      void queryClient.invalidateQueries({ queryKey: queryKeys.orders.detail(order.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.orders.all });

      // Another method may be selected by now than the one that was recorded.
      const message =
        attempt === unanswered
          ? t("orders.record_payment_success_earlier", { method: getPaymentMethodLabel(store, attempt.providerId) })
          : t("orders.record_payment_success");
      toast.success(message, {
        ...(isCash && changeDue > 0
          ? { description: `${t("checkout.change_due")}: ${formatPrice(changeDue, currency || "")}` }
          : {}),
      });
      onClose?.();

      // The customer has now paid: print the receipt, from the paid order, like checkout does.
      const printer = getDefaultPrinter();
      if (printer && printer.autoPrintReceipt !== false) {
        void (async () => {
          try {
            const { order: paid } = await sdk.admin.order.retrieve(order.id, { fields: ORDER_DETAIL_FIELDS });
            await printOrderReceipt(paid);
          } catch (printError) {
            void logger.warn(`Receipt after recorded payment did not print: ${safeStringify(printError)}`);
            toast.error(t("orders.receipt_did_not_print"), {
              description: printerIssueStaffHintToast(printer.name),
            });
          }
        })();
      }
    } catch (error) {
      handleErrorToast(error, { fallback: t("orders.record_payment_failed") });
    } finally {
      submissionRef.current = false;
      setIsProcessing(false);
    }
  }, [store, selectedMethod, order, isTopUp, isCashBlocked, recordCash, openDrawer, processPaymentCollection, printOrderReceipt, getDefaultPrinter, queryClient, onClose, t, isCashSelected, cashDue, cashRoundingActive, currency, tender.canProcessPayment, tender.change, tender.customerPaid]);

  return {
    methods,
    selectedMethod,
    setSelectedMethod,
    total,
    currency,
    isProcessing,
    handleConfirm,
    isCashSelected,
    cashDue,
    tender,
    handleCashKeyDown,
  };
};
