const PERIOD_DAYS = { today: 1, "3_days": 3, "7_days": 7 } as const;

/** Which orders the list loads by date; "" is all of them. */
export type OrderPeriod = "" | keyof typeof PERIOD_DAYS;

const isPeriod = (value: unknown): value is keyof typeof PERIOD_DAYS =>
  Object.keys(PERIOD_DAYS).includes(String(value));

/** Midnight at the shop on the period's first day; today counts as one of its days. */
export function periodStart(period: OrderPeriod, now = new Date()): string | undefined {
  if (!period) return undefined;
  // Calendar days, not 24-hour steps: a clock change must not move the start off midnight.
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - PERIOD_DAYS[period] + 1).toISOString();
}

/** The shop's calendar day, e.g. "2026-12-25". */
export function localDay(now = new Date()): string {
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The saved period, only on the day it was chosen: left on, it would hide older orders unnoticed. */
export function restorePeriod(saved: { period?: unknown; period_day?: unknown }, now = new Date()): OrderPeriod {
  return isPeriod(saved.period) && saved.period_day === localDay(now) ? saved.period : "";
}
