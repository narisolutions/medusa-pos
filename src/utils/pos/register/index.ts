import { fromMinorUnits, toMinorUnits, toNumber } from "@/utils/pos/pricing";
import { AdminOrder, AdminStore } from "@medusajs/types";
import {
  getMethodType,
  getPaymentMethodsForSettings,
  type PaymentMethodType,
} from "@/utils/settings/store/metadata";
import { getOrderPaymentProviderId, SYSTEM_DEFAULT_PROVIDER } from "@/utils/pos/payment";
import type { RegisterSession } from "@/types/register";

/**
 * Cash-reconciliation helpers. Pure and (mostly) backend-agnostic — the only
 * Medusa-aware seam is `shiftPayments`, which reads payment collections.
 * See docs/cash-reconciliation/09-portability.md.
 *
 * Sums run in integer minor units (tetri) and return display units: added as floats,
 * 100 + 14.99 + 5.49 … drifts to 132.26999999999998 and a balanced drawer reads SHORT.
 */

/**
 * Stable business-day key ("YYYY-MM-DD") for a timestamp, shifted by `cutoffHour`
 * so late-night sales stay in the same shift. With cutoffHour=4, 1am counts as the
 * previous business day.
 */
export function businessDay(ts: string | number | Date, cutoffHour: number): string {
  const d = new Date(ts);
  d.setHours(d.getHours() - cutoffHour);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** True when an open session belongs to a business day before "now". */
export function isStaleSession(
  session: RegisterSession,
  cutoffHour: number,
  now: Date = new Date()
): boolean {
  return businessDay(session.openedAt, cutoffHour) < businessDay(now, cutoffHour);
}

/**
 * True when the blocking open-register dialog should be shown:
 * - no session yet, or
 * - the open session belongs to an earlier business day (stale → must reconcile), or
 * - the last session was *closed* on an earlier business day (a new day has started).
 * A session closed on the current business day is dormant — closing for the day must
 * not immediately re-prompt an open.
 */
export function needsOpenRegister(
  session: RegisterSession | null | undefined,
  cutoffHour: number,
  now: Date = new Date()
): boolean {
  if (!session) return true;
  if (session.status === "open") return isStaleSession(session, cutoffHour, now);
  // closed: prompt only if it operated on an earlier business day
  return businessDay(session.openedAt, cutoffHour) < businessDay(now, cutoffHour);
}

type ShiftPayment = {
  amount: number;
  method: PaymentMethodType;
  refunds: number[];
  /** Taken with the sale itself, not later for added items or an exchange. */
  isSale: boolean;
  /** Medusa's fallback provider took it and no attempt names the real method. */
  isMethodUnknown: boolean;
};

const sessionStamp = (order: AdminOrder): string | undefined => {
  const stamp = (order.metadata as Record<string, unknown> | null | undefined)?.register_session_id;
  return typeof stamp === "string" && stamp.length > 0 ? stamp : undefined;
};

/**
 * The payments a shift counts for an order: captured ones only, as a failed capture leaves a
 * payment that took no money. With none captured, a completed order's authorized ones count:
 * checkout finishes such a sale as paid, with the cash in the drawer. On an order no till
 * stamped (a web shop's), only those made with one of the store's own methods, or carrying
 * a till's cash stamp.
 */
export function shiftPayments(order: AdminOrder, store: AdminStore | null | undefined): ShiftPayment[] {
  const tillMethods = sessionStamp(order)
    ? null
    : new Set(getPaymentMethodsForSettings(store).map((method) => method.id?.toLowerCase()));

  const collections = order.payment_collections ?? [];
  const isCaptured = (payment: { captured_at?: unknown }) => payment.captured_at !== null;
  const anyCaptured = collections.some((collection) => collection.payments?.some(isCaptured));
  // Not a pay-later order: the backend completes one on delivery, paid or not.
  const isFinishedAsPaid = order.status === "completed" && order.metadata?.pay_later !== true;
  const counts = anyCaptured ? isCaptured : () => isFinishedAsPaid;

  return [...collections]
    .sort((a, b) => new Date(a.created_at ?? 0).getTime() - new Date(b.created_at ?? 0).getTime())
    .map((collection) => ({
      collection,
      taken: (collection.payments ?? []).filter(counts),
    }))
    // An edit on an unpaid order replaces its collection, so the first one paid is the sale.
    .filter(({ taken }) => taken.length > 0)
    .flatMap(({ collection, taken }, index) =>
      taken.flatMap((payment) => {
        // markAsPaid captures as pp_system_default; the session keeps the real method.
        const providerId =
          payment.provider_id === SYSTEM_DEFAULT_PROVIDER
            ? (collection.payment_sessions?.[0]?.provider_id ?? getOrderPaymentProviderId(order))
            : payment.provider_id;
        const isMethodUnknown = providerId === SYSTEM_DEFAULT_PROVIDER;
        const isTills =
          !tillMethods ||
          tillMethods.has(providerId?.toLowerCase() ?? "") ||
          (isMethodUnknown && cashCollectedFromMeta(order) !== null);
        if (!isTills) return [];
        const refunds = (payment as { refunds?: { amount?: unknown }[] }).refunds ?? [];
        return [
          {
            amount: toNumber(payment.amount),
            method: getMethodType(store, providerId),
            refunds: refunds.map((refund) => toNumber(refund.amount)),
            isSale: index === 0,
            isMethodUnknown,
          },
        ];
      })
    );
}

/** An order's effect on the drawer: cash in less cash refunded, in display units. */
export function orderCashContribution(
  order: AdminOrder,
  store: AdminStore | null | undefined
): number {
  const { sales, refunds } = orderCashParts(order, store);
  return fromMinorUnits(toMinorUnits(sales) - toMinorUnits(refunds));
}

/**
 * An order's drawer cash split into what came in and what was refunded, in display units.
 * A cancelled order counts for nothing.
 */
export function orderCashParts(
  order: AdminOrder,
  store: AdminStore | null | undefined
): { sales: number; refunds: number } {
  if (order.status === "canceled") return { sales: 0, refunds: 0 };

  const payments = shiftPayments(order, store);
  const cash = payments.filter((payment) => payment.method === "cash");
  const sum = (amounts: number[]) => amounts.reduce((total, amount) => total + toMinorUnits(amount), 0);
  const saleCash = cash.filter((payment) => payment.isSale).map((payment) => payment.amount);
  const topUps = cash.filter((payment) => !payment.isSale).map((payment) => payment.amount);

  // The rounded cash stamped at checkout is what hit the drawer, but the stamp outlives a
  // failed capture: it stands for the sale's cash only when some was taken, or when the
  // payment doesn't say how it was made.
  const collected = cashCollectedFromMeta(order);
  const mayBeCash = saleCash.length > 0 || payments.some((payment) => payment.isSale && payment.isMethodUnknown);
  const sale = mayBeCash && collected != null ? toMinorUnits(collected) : sum(saleCash);

  return {
    sales: fromMinorUnits(sale + sum(topUps)),
    refunds: fromMinorUnits(sum(cash.flatMap((payment) => payment.refunds))),
  };
}

/** Rounded cash collected, stamped at checkout (`metadata.cash_collected`), or null. */
function cashCollectedFromMeta(order: AdminOrder): number | null {
  const raw = (order.metadata as Record<string, unknown> | null | undefined)
    ?.cash_collected;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim() !== "") {
    const n = parseFloat(raw);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Sum of mid-shift pay-ins and drops for a session (display units, positive). No-sales move nothing. */
export function movementTotals(session: RegisterSession): {
  payins: number;
  drops: number;
} {
  let payins = 0;
  let drops = 0;
  for (const m of session.movements) {
    if (m.type === "payin") payins += toMinorUnits(m.amount);
    else if (m.type === "drop") drops += toMinorUnits(m.amount);
  }
  return { payins: fromMinorUnits(payins), drops: fromMinorUnits(drops) };
}

/**
 * The session's own orders among those created since it opened: the ones a till stamped with
 * it, and unstamped ones a till took money for.
 */
export function ordersForSession(
  orders: AdminOrder[],
  session: RegisterSession,
  store: AdminStore | null | undefined
): AdminOrder[] {
  return orders.filter((order) => {
    const stamp = sessionStamp(order);
    return stamp ? stamp === session.id : shiftPayments(order, store).length > 0;
  });
}

/**
 * Expected drawer cash for a session:
 *   openingFloat + cash sales - cash refunds + pay-ins - drops
 */
export function computeExpectedCash(
  session: RegisterSession,
  orders: AdminOrder[],
  store: AdminStore | null | undefined
): number {
  const sales = orders.reduce(
    (sum, order) => sum + toMinorUnits(orderCashContribution(order, store)),
    0
  );
  const { payins, drops } = movementTotals(session);

  return fromMinorUnits(toMinorUnits(session.openingFloat) + sales + toMinorUnits(payins) - toMinorUnits(drops));
}

export function newSessionId(): string {
  return `reg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function newMovementId(): string {
  return `mov_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Cash moved on an order created before this session opened. The session's
 * expected cash only scans orders created since it opened, so that cash must be
 * recorded as a movement; an order created in the session is already counted.
 */
export function needsSessionMovement(
  order: { created_at?: string | Date | null },
  session: RegisterSession | null
): boolean {
  if (!session || session.status !== "open" || !order.created_at) return false;
  return new Date(order.created_at).getTime() < new Date(session.openedAt).getTime();
}
