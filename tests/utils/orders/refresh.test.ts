import { beforeEach, describe, expect, it } from "vitest";
import { queryClient, queryKeys } from "@/config/query";
import { refreshOrdersAfterSale } from "@/utils/orders/refresh";

const isStale = (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated;
const keys = { list: queryKeys.orders.list(), session: queryKeys.orders.session("2026-12-01"), recent: queryKeys.orders.recent };

beforeEach(() => {
  queryClient.clear();
  for (const key of Object.values(keys)) queryClient.setQueryData(key, []);
});

describe("refreshOrdersAfterSale", () => {
  it("leaves the badge's 1,000-order scan alone after a delivered sale, which it does not count", () => {
    refreshOrdersAfterSale({ delivered: true });
    expect([isStale(keys.list), isStale(keys.session), isStale(keys.recent)]).toEqual([true, true, false]);
  });

  it("refreshes the badge when the goods were not handed over", () => {
    refreshOrdersAfterSale({ delivered: false });
    expect([isStale(keys.list), isStale(keys.session), isStale(keys.recent)]).toEqual([true, true, true]);
  });
});
