import { useState } from "react";
import constants from "@/utils/constants";
import { cashChange } from "@/utils/pos/pricing";
import { addNote, EMPTY_TENDER, exactTender, removeNote, typeTender } from "@/utils/pos/payment/tender";

/**
 * The cash a customer hands over: typed, keyed on the numpad or counted in
 * notes, and the change it leaves. Shared by checkout and Record payment, so a
 * pay-later order takes cash the way a sale does.
 */
export const useCashTender = (total: number, isCashType: boolean) => {
  const [tender, setTender] = useState(EMPTY_TENDER);
  const { paid: customerPaid, billCounts, isPrefilled } = tender;

  const handleCashValueChange = (value: string) => setTender((prev) => typeTender(prev, value));

  const handleQuickAmount = (amount: number, remove: boolean = false) =>
    setTender((prev) => (remove ? removeNote(prev, amount) : addNote(prev, amount)));

  const handleExactAmount = () => setTender(exactTender(total));

  const resetCashState = () => setTender(EMPTY_TENDER);

  /** The amount was left from before, e.g. the window was reopened: the next key types over it. */
  const markPrefilled = () => setTender((prev) => ({ ...prev, isPrefilled: true }));

  const change =
    isCashType && customerPaid
      ? cashChange(parseFloat(customerPaid) || 0, total)
      : 0;

  const canProcessPayment =
    isCashType
      ? cashChange(parseFloat(customerPaid) || 0, total) >= 0
      : true;

  return {
    customerPaid,
    isPrefilled,
    change,
    canProcessPayment,
    handleCashValueChange,
    handleQuickAmount,
    handleClearBillCounts: resetCashState,
    handleExactAmount,
    resetCashState,
    markPrefilled,
    billCounts,
    quickAmounts: constants.QUICK_CASH_AMOUNTS,
  };
};

export type CashTender = ReturnType<typeof useCashTender>;
