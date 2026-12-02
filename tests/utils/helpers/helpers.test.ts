import { describe, it, expect } from "vitest";
import { setLocale } from "@/i18n";
import { formatTimeAgo, isNetworkError, isNotFoundError } from "@/utils/helpers";

describe("isNetworkError", () => {
  it("recognises a request that got no answer", () => {
    expect(isNetworkError(new Error("error sending request for url (https://x/admin/regions)"))).toBe(true);
    expect(isNetworkError(new Error("Failed to fetch"))).toBe(true);
    expect(isNetworkError(new Error("Request timed out after 15s"))).toBe(true);
  });

  it("recognises the plain string Tauri's HTTP plugin rejects with", () => {
    expect(isNetworkError("error sending request for url (https://x/admin/stores)")).toBe(true);
  });

  it("does not treat an HTTP answer as a network failure", () => {
    expect(isNetworkError(Object.assign(new Error("error sending request"), { status: 502 }))).toBe(false);
    expect(isNetworkError(Object.assign(new Error("Not found"), { status: 404 }))).toBe(false);
  });

  it("ignores everything that is not an error about the connection", () => {
    expect(isNetworkError(new Error("Insufficient stock"))).toBe(false);
    expect(isNetworkError("Insufficient stock")).toBe(false);
    expect(isNetworkError(null)).toBe(false);
    expect(isNetworkError(undefined)).toBe(false);
  });
});

describe("isNotFoundError", () => {
  it("is true only for a 404 from the backend", () => {
    expect(isNotFoundError(Object.assign(new Error("Not found"), { status: 404 }))).toBe(true);
    expect(isNotFoundError(Object.assign(new Error("Server"), { status: 500 }))).toBe(false);
    expect(isNotFoundError(new Error("error sending request"))).toBe(false);
    expect(isNotFoundError(null)).toBe(false);
  });
});

describe("formatTimeAgo", () => {
  const ago = (minutes: number) => formatTimeAgo(new Date(Date.now() - minutes * 60_000 - 1000).toISOString());

  it("counts in the largest unit that fits", () => {
    expect([ago(0), ago(1), ago(5), ago(180), ago(3 * 24 * 60), ago(15 * 24 * 60)]).toEqual([
      "now",
      "1 minute ago",
      "5 minutes ago",
      "3 hours ago",
      "3 days ago",
      "2 weeks ago",
    ]);
  });

  it("speaks the till's language", async () => {
    await setLocale("ka");
    try {
      expect(ago(5)).toBe("5 წუთის წინ");
    } finally {
      await setLocale("en");
    }
  });
});
