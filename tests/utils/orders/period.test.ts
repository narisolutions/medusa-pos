import { afterEach, describe, expect, it, vi } from "vitest";
import { localDay, periodStart, restorePeriod } from "@/utils/orders/period";

afterEach(() => vi.unstubAllEnvs());

/** The till's clock in the given zone. */
const at = (timeZone: string, iso: string) => {
  vi.stubEnv("TZ", timeZone);
  return new Date(iso);
};

describe("periodStart", () => {
  it("starts today at the shop's midnight, not UTC's", () => {
    // 01:30 on the 25th in Tbilisi is still the 24th in UTC.
    expect(periodStart("today", at("Asia/Tbilisi", "2026-12-24T21:30:00Z"))).toBe("2026-12-24T20:00:00.000Z");
    expect(periodStart("today", at("America/New_York", "2026-12-25T02:00:00Z"))).toBe("2026-12-24T05:00:00.000Z");
  });

  it("counts today as one of the days", () => {
    const now = at("Asia/Tbilisi", "2026-12-25T10:00:00Z");
    expect(periodStart("3_days", now)).toBe("2026-12-22T20:00:00.000Z");
    expect(periodStart("7_days", now)).toBe("2026-12-18T20:00:00.000Z");
  });

  it("reaches into the previous month and year", () => {
    expect(periodStart("7_days", at("Asia/Tbilisi", "2027-01-02T10:00:00Z"))).toBe("2026-12-26T20:00:00.000Z");
  });

  it("starts at midnight across a clock change", () => {
    expect(periodStart("3_days", at("Europe/Berlin", "2026-10-26T10:00:00Z"))).toBe("2026-10-23T22:00:00.000Z");
  });

  it("stays the same all day, so the list isn't loaded again and again", () => {
    expect(periodStart("today", at("Asia/Tbilisi", "2026-12-25T05:00:00Z"))).toBe(
      periodStart("today", at("Asia/Tbilisi", "2026-12-25T19:59:59Z"))
    );
  });

  it("has no start when every order is shown", () => {
    expect(periodStart("")).toBeUndefined();
  });
});

describe("restorePeriod", () => {
  const now = () => at("Asia/Tbilisi", "2026-12-25T10:00:00Z");

  it("keeps the period for the rest of the day", () => {
    expect(restorePeriod({ period: "7_days", period_day: localDay(now()) }, now())).toBe("7_days");
  });

  it("shows every order again the next day", () => {
    expect(restorePeriod({ period: "today", period_day: "2026-12-24" }, now())).toBe("");
  });

  it("shows every order for filters saved by an older version, or an unknown period", () => {
    expect(restorePeriod({}, now())).toBe("");
    expect(restorePeriod({ period: "year", period_day: "2026-12-25" }, now())).toBe("");
  });

  it("goes by the shop's day just after midnight", () => {
    expect(localDay(at("Asia/Tbilisi", "2026-12-24T21:30:00Z"))).toBe("2026-12-25");
  });
});
