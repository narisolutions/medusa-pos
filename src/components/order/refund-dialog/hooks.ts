import { useCallback, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AdminOrder } from "@medusajs/types";
import { getSdk } from "@/config/medusa";
import { queryKeys } from "@/config/query";
import { useTranslation, t as translate } from "@/i18n";
import schemas from "@/utils/schemas";
import { coercedZodResolver } from "@/utils/schemas/resolver";
import { Forms } from "@/types/form";
import {
  formatPrice,
  getApiErrorMessage,
  getOrderCurrency,
  handleErrorToast,
  isUnanswered,
} from "@/utils/helpers";
import { logger, safeStringify } from "@/utils/logger";
import { useQueryStore } from "@/hooks/queries/useQueryStore";
import { useQueryRefundReasons } from "@/hooks/queries/useQueryRefundReasons";
import { usePostSaleCash } from "@/hooks/order/usePostSaleCash";
import { getMethodType } from "@/utils/settings/store/metadata";
import {
  allocateRefund,
  defaultRefundPayment,
  getPaymentMethodLabel,
  getRefundablePayments,
  paymentsCovering,
} from "@/utils/pos/payment";
import { checkRefund, readRefundIds, type RefundPart } from "@/utils/pos/payment/refund";

type Part = RefundPart & { isCash: boolean; method: string };

/** One tap on "Refund now", kept while the server hasn't said whether a part of it was made. */
type RefundAttempt = {
  orderId: string;
  amount: number;
  parts: Part[];
  done: Part[];
  unanswered?: Part;
  /** Refund ids on the order before anything was sent. */
  before: ReadonlySet<string>;
  lockedAmount?: number;
  cashLogged: number;
};

const sumOf = (parts: Part[]) => parts.reduce((sum, part) => sum + part.amount, 0);
const methodsOf = (parts: Part[]) => [...new Set(parts.map((part) => part.method))].filter(Boolean).join(", ");
const cashIn = (parts: Part[]) => sumOf(parts.filter((part) => part.isCash));

/**
 * `lockedAmount`: what a post-sale change left owing, not editable. The cashier
 * picks which payment returns it when one can alone; otherwise it is split.
 */
export const useRefund = (
  order: AdminOrder,
  isOpen: boolean,
  onClose: () => void,
  lockedAmount?: number,
  onRefunded?: (amount: number, method: string) => void
) => {
  const isLocked = lockedAmount !== undefined;
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data: store } = useQueryStore();
  const { data: refundReasons = [] } = useQueryRefundReasons(isOpen);
  const { record: recordCash, openDrawer, isCashBlocked } = usePostSaleCash();

  const [step, setStep] = useState<"form" | "confirm">("form");
  const [isProcessing, setIsProcessing] = useState(false);
  // A refund is irreversible, so a double-tap must never send two requests.
  const submissionRef = useRef(false);
  const attemptRef = useRef<RefundAttempt | null>(null);
  /** The dialog was closed, or another amount or payment chosen, since: its parts are not sent any more. */
  const isOutdatedRef = useRef(false);
  const outdateAttempt = useCallback(() => {
    isOutdatedRef.current = true;
  }, []);

  const payments = useMemo(() => getRefundablePayments(order), [order]);
  const covering = useMemo(
    () => (isLocked ? paymentsCovering(payments, lockedAmount) : []),
    [isLocked, payments, lockedAmount]
  );
  const defaultPaymentId = () =>
    (isLocked ? defaultRefundPayment(covering, lockedAmount) : undefined)?.id ??
    payments[0]?.id ??
    "";
  const [selectedPaymentId, setSelectedPaymentId] = useState(defaultPaymentId);

  const selectedPayment =
    payments.find((payment) => payment.id === selectedPaymentId) ?? payments[0];
  const refundable = isLocked
    ? payments.reduce((sum, payment) => sum + payment.refundable, 0)
    : selectedPayment?.refundable ?? 0;
  const currency = getOrderCurrency(order);
  const allocation = useMemo(() => {
    if (!isLocked) return null;
    if (covering.length === 0) return allocateRefund(payments, lockedAmount);
    const chosen =
      covering.find((p) => p.id === selectedPaymentId) ?? defaultRefundPayment(covering, lockedAmount);
    return chosen ? [{ id: chosen.id, amount: lockedAmount }] : null;
  }, [isLocked, covering, payments, lockedAmount, selectedPaymentId]);
  const initialAmount = (first?: { refundable: number }) =>
    isLocked ? lockedAmount : first?.refundable ?? 0;

  const form = useForm<Forms["Refund"]>({
    resolver: coercedZodResolver(schemas.refund),
    defaultValues: {
      amount: initialAmount(payments[0]),
      refundReasonId: "",
      note: "",
    },
  });

  const [amountText, setAmountText] = useState(() => {
    const initial = initialAmount(payments[0]);
    return initial > 0 ? String(initial) : "";
  });

  // Filled in, not typed: the numpad's next key types over it.
  const [isAmountPrefilled, setIsAmountPrefilled] = useState(true);

  const setAmount = useCallback(
    (value: string, isPrefilled = false) => {
      outdateAttempt();
      setAmountText(value);
      setIsAmountPrefilled(isPrefilled);
      form.setValue("amount", Number(value) || 0);
      form.clearErrors("amount");
    },
    [form, outdateAttempt]
  );

  // Reopening after a partial refund must not prefill the stale amount, so the
  // dialog resets on the closed→open edge (React's alternative to a reset effect).
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      const first = payments[0];
      setStep("form");
      setSelectedPaymentId(defaultPaymentId());
      const initial = initialAmount(first);
      setAmountText(initial > 0 ? String(initial) : "");
      setIsAmountPrefilled(true);
      form.reset({
        amount: initial,
        refundReasonId: "",
        note: "",
        });
    }
  }

  const handleSelectPayment = useCallback(
    (paymentId: string) => {
      outdateAttempt();
      setSelectedPaymentId(paymentId);
      // Locked: the amount is what is owed, whichever payment returns it.
      if (isLocked) return;
      const next = payments.find((payment) => payment.id === paymentId);
      setAmount(next ? String(next.refundable) : "", true);
    },
    [isLocked, payments, setAmount, outdateAttempt]
  );

  const handleRefundFull = useCallback(() => {
    setAmount(String(refundable), true);
  }, [refundable, setAmount]);

  // The refundable ceiling depends on the payment, not the form, so it is checked
  // here rather than in the schema — matching the close-register flow.
  const handleValidate = form.handleSubmit((data) => {
    if (!selectedPayment) return;

    if (isLocked && !allocation) {
      form.setError("amount", {
        message: translate("orders.refund_locked_uncovered", {
          available: formatPrice(refundable, currency),
        }),
      });
      return;
    }

    if (data.amount > refundable) {
      form.setError("amount", {
        message: translate("orders.refund_exceeds_refundable"),
      });
      return;
    }

    setStep("confirm");
  });

  /** Resolves once the order page has the new data, or the read failed. */
  const refreshOrder = useCallback((): Promise<void> => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.orders.all });
    return queryClient.invalidateQueries({ queryKey: queryKeys.orders.detail(order.id) });
  }, [queryClient, order.id]);

  const handleClose = useCallback(() => {
    outdateAttempt();
    onClose();
  }, [outdateAttempt, onClose]);

  const logCash = useCallback(
    async (attempt: RefundAttempt): Promise<{ missing: number }> => {
      // In whole cents: subtracting amounts leaves a remainder like 20.199999.
      const amount = Math.round((cashIn(attempt.done) - attempt.cashLogged) * 100) / 100;
      if (amount <= 0) return { missing: 0 };
      openDrawer();
      try {
        await recordCash(order, "drop", amount, t("orders.post_sale.movement_refund", { id: order.display_id }));
        attempt.cashLogged += amount;
        return { missing: 0 };
      } catch (error) {
        void logger.error(`Refunded cash was not logged in the register: ${safeStringify(error)}`);
        return { missing: amount };
      }
    },
    [recordCash, openDrawer, order, t]
  );

  /** The refund is over, so nothing will log this cash later: the cashier must. */
  const logCashOrSay = useCallback(
    async (attempt: RefundAttempt) => {
      const { missing } = await logCash(attempt);
      if (missing > 0) toast.error(t("orders.refund_cash_not_logged", { amount: formatPrice(missing, currency) }));
    },
    [logCash, currency, t]
  );

  /** What the form asks for now; null when the register is closed for cash. */
  const startAttempt = useCallback(async (before?: ReadonlySet<string>): Promise<RefundAttempt | null> => {
    const { amount } = form.getValues();
    const parts = (allocation ?? (selectedPayment ? [{ id: selectedPayment.id, amount }] : [])).map((part) => {
      const providerId = payments.find((p) => p.id === part.id)?.providerId;
      return {
        ...part,
        isCash: getMethodType(store, providerId) === "cash",
        method: getPaymentMethodLabel(store, providerId),
      };
    });
    if (parts.length === 0) return null;
    if (isCashBlocked && cashIn(parts) > 0) {
      handleErrorToast(t("checkout.register_closed"));
      return null;
    }
    return {
      orderId: order.id,
      amount,
      parts,
      done: [],
      before: before ?? (await readRefundIds(order.id)),
      lockedAmount,
      cashLogged: 0,
    };
  }, [form, allocation, selectedPayment, payments, store, isCashBlocked, order.id, lockedAmount, t]);

  const handleConfirm = useCallback(async () => {
    if (submissionRef.current) return;
    submissionRef.current = true;
    setIsProcessing(true);

    // The page can move on to another order while this hook stays.
    let attempt = attemptRef.current?.orderId === order.id ? attemptRef.current : null;
    attemptRef.current = null;

    /** Nothing more is sent until the server can say whether the last part was made. */
    const waitForServer = async (unsure: RefundAttempt) => {
      attemptRef.current = unsure;
      await logCash(unsure);
      handleErrorToast(t("orders.refund_unconfirmed"));
    };

    try {
      // Kept for a second try, so a refund the server makes late still counts as new.
      const before = attempt?.before;
      if (attempt?.unanswered) {
        const outcome = await checkRefund(order.id, attempt.unanswered, attempt.before);
        if (outcome === "unknown") return await waitForServer(attempt);
        if (outcome === "made") attempt.done.push(attempt.unanswered);
        attempt.unanswered = undefined;

        if (attempt.done.length === 0) attempt = null;
        else if (isOutdatedRef.current) {
          // The order on screen may not show this money yet, so nothing is sent on top of it.
          const reloaded = refreshOrder();
          await logCashOrSay(attempt);
          const isWholeSettlement =
            isLocked && attempt.lockedAmount === lockedAmount && attempt.done.length === attempt.parts.length;
          if (isWholeSettlement) onRefunded?.(attempt.amount, methodsOf(attempt.parts));
          // The message sends the cashier to the order, so it must already show this refund.
          await reloaded;
          toast.warning(t("orders.refund_earlier_made", { amount: formatPrice(sumOf(attempt.done), currency) }));
          onClose();
          return;
        }
      }

      attempt ??= await startAttempt(before);
      if (!attempt) return;
      isOutdatedRef.current = false;

      const { refundReasonId, note } = form.getValues();
      // Sequential: if one fails, what already went through is still on record.
      for (const part of attempt.parts) {
        if (attempt.done.includes(part)) continue;
        try {
          await getSdk().admin.payment.refund(part.id, {
            amount: part.amount,
            ...(refundReasonId ? { refund_reason_id: refundReasonId } : {}),
            ...(note?.trim() ? { note: note.trim() } : {}),
          });
        } catch (error) {
          if (!isUnanswered(error)) throw error;
          attempt.unanswered = part;
          const outcome = await checkRefund(order.id, part, attempt.before);
          if (outcome === "unknown") return await waitForServer(attempt);
          if (outcome === "not_made") throw error;
          attempt.unanswered = undefined;
        }
        attempt.done.push(part);
      }

      void refreshOrder();
      await logCashOrSay(attempt);

      onRefunded?.(attempt.amount, methodsOf(attempt.parts));
      toast.success(t("orders.refund_success", { amount: formatPrice(attempt.amount, currency) }));
      onClose();
    } catch (error) {
      void refreshOrder();
      // A split refund can fail after its first part: that money has left, so it is
      // recorded and the cashier is told, rather than reported as nothing happened.
      if (attempt && attempt.done.length > 0) {
        await logCashOrSay(attempt);
        handleErrorToast(
          t("orders.refund_partial", {
            amount: formatPrice(sumOf(attempt.done), currency),
            error: getApiErrorMessage(error, t("orders.refund_failed")),
          })
        );
        onClose();
      } else {
        // Not made so far, but a slow server may still make it: the next tap looks again.
        if (attempt?.unanswered) attemptRef.current = attempt;
        handleErrorToast(getApiErrorMessage(error, t("orders.refund_failed")));
        setStep("form");
      }
    } finally {
      submissionRef.current = false;
      setIsProcessing(false);
    }
  }, [startAttempt, logCash, logCashOrSay, refreshOrder, order.id, form, isLocked, lockedAmount, currency, onClose, onRefunded, t]);

  const labelOf = (id: string) =>
    getPaymentMethodLabel(store, payments.find((p) => p.id === id)?.providerId);
  const targets = allocation ?? (selectedPayment ? [{ id: selectedPayment.id, amount: 0 }] : []);

  return {
    isLocked,
    form,
    step,
    setStep,
    payments: isLocked ? covering : payments,
    // Where the money goes back to, for the confirmation text.
    refundMethodLabel: [...new Set(targets.map((r) => labelOf(r.id)).filter(Boolean))].join(", "),
    splitParts:
      allocation && allocation.length > 1
        ? allocation.map((a) => ({ label: labelOf(a.id), amount: a.amount }))
        : [],
    selectedPayment,
    selectedPaymentId: selectedPayment?.id ?? "",
    handleSelectPayment,
    refundable,
    currency,
    amountText,
    isAmountPrefilled,
    setAmount,
    handleRefundFull,
    refundReasons,
    isProcessing,
    handleValidate,
    handleConfirm,
    handleClose,
  };
};
