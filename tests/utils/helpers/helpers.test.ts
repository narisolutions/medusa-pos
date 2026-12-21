import { beforeEach, describe, it, expect, vi } from "vitest";
import { setLocale } from "@/i18n";
import { formatTimeAgo, handleErrorToast, isNetworkError, isNotFoundError } from "@/utils/helpers";

const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
beforeEach(() => toast.error.mockClear());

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

describe("handleErrorToast", () => {
  const httpError = (body: unknown) =>
    Object.assign(new Error("HTTP 400: Bad Request"), { status: 400, statusText: "Bad Request", body });

  it("shows the reason the server gave, not the status line", () => {
    handleErrorToast(httpError({ type: "invalid_data", message: "Order is already paid" }));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("Order is already paid");
  });

  it("falls back to the status line when the server gave none", () => {
    handleErrorToast(httpError(undefined));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("HTTP 400: Bad Request");
  });

  it("does not show a proxy's error page", () => {
    handleErrorToast(httpError("<!DOCTYPE html><html><body>502 Bad Gateway</body></html>"));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("HTTP 400: Bad Request");
  });

  it("keeps its own message for a lost connection, but not for a refusal that mentions one", () => {
    handleErrorToast(new Error("Request timed out after 15s"));
    expect(toast.error.mock.calls[0][1]).toEqual({ id: "network-unreachable" });
    handleErrorToast(httpError({ message: "The terminal timed out" }));
    expect(toast.error).toHaveBeenLastCalledWith("The terminal timed out");
  });

  it("uses the caller's words when the error says nothing", () => {
    handleErrorToast({}, { fallback: "The order could not be created" });
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("The order could not be created");
  });
});
