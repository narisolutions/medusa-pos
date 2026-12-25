import { fromMinorUnits, toMinorUnits } from "@/utils/pos/pricing";

/** The cash a customer hands over, as shown in the amount field. */
export type Tender = {
  paid: string;
  /** How many of each note were tapped. */
  billCounts: Record<number, number>;
  /** Filled in by a button, not typed: the numpad's next key types over it. */
  isPrefilled: boolean;
};

export const EMPTY_TENDER: Tender = { paid: "", billCounts: {}, isPrefilled: false };

const paidAmount = (tender: Tender): number => parseFloat(tender.paid) || 0;

/** The field's new value, from the numpad or a keyboard. */
export function typeTender(tender: Tender, paid: string): Tender {
  const isTypedOver = tender.isPrefilled && !paid.startsWith(tender.paid);
  const forgetNotes = isTypedOver || paid === "" || paid === "0";
  return { paid, billCounts: forgetNotes ? {} : tender.billCounts, isPrefilled: false };
}

export function addNote(tender: Tender, note: number): Tender {
  return {
    paid: (paidAmount(tender) + note).toString(),
    billCounts: { ...tender.billCounts, [note]: (tender.billCounts[note] || 0) + 1 },
    isPrefilled: true,
  };
}

export function removeNote(tender: Tender, note: number): Tender {
  const { [note]: count = 0, ...others } = tender.billCounts;
  return {
    paid: Math.max(0, paidAmount(tender) - note).toString(),
    billCounts: count > 1 ? { ...others, [note]: count - 1 } : others,
    isPrefilled: true,
  };
}

export function exactTender(total: number): Tender {
  return { paid: fromMinorUnits(toMinorUnits(total)).toString(), billCounts: {}, isPrefilled: true };
}
