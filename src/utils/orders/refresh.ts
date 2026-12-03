import { hashKey } from "@tanstack/react-query";
import { queryClient, queryKeys } from "@/config/query";

/** Re-reads the order lists after a sale, but not the badge's large scan when the sale can't change its count. */
const refreshOrdersAfterSale = ({ delivered }: { delivered: boolean }): void => {
  const badgeScan = hashKey(queryKeys.orders.recent);
  void queryClient.invalidateQueries({
    queryKey: queryKeys.orders.all,
    predicate: (query) => !delivered || query.queryHash !== badgeScan,
  });
};

export { refreshOrdersAfterSale };
