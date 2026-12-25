import { QueryClient } from "@tanstack/react-query";
import type { UseQueryOrdersOptions } from "@/types/utils";

// staleTime tiers: `standard` is the client-wide default; `static` is for reference
// data that only changes on backend reconfiguration (cleared on backend-URL change).
export const STALE_TIME = {
  standard: 1000 * 60 * 4,
  static: 1000 * 60 * 30,
} as const;

export const queryClient = new QueryClient({
    defaultOptions: {
        // "always": a till offline must hear "can't reach the server", not wait on a request
        // React Query paused because the browser reports no network.
        queries: {
            gcTime: 1000 * 60 * 30,
            staleTime: STALE_TIME.standard,
            retry: false,
            networkMode: "always",
        },
        mutations: {
            retry: false,
            networkMode: "always",
        },
    },
});

// Single home for every query key — never inline string arrays at call sites. Order lists
// nest under ["orders"]; the detail key stays singular so after-sale invalidation skips it.
export const queryKeys = {
  store: ["store"] as const,
  regions: ["regions"] as const,
  vatRate: ["vat-rate"] as const,
  salesChannels: ["sales-channels"] as const,
  shippingOptions: ["shipping-options"] as const,
  stockLocations: ["stock-locations"] as const,
  terminalStockLocationId: ["stock-locations", "terminal"] as const,
  paymentProviders: ["payment-providers"] as const,
  refundReasons: ["refund-reasons"] as const,
  posPlugin: ["pos-plugin-installed"] as const,
  backendHealth: ["backend-health"] as const,
  // This till's closed register sessions, from local storage.
  registerHistory: ["register-history"] as const,
  // The newest release notes opened on this till, from local storage.
  whatsNewSeen: ["whats-new-seen"] as const,
  printerStatus: (printerId: string) => ["printer-status", printerId] as const,
  products: {
    all: ["products"] as const,
    list: (salesChannelId?: string) => ["products", salesChannelId] as const,
    byBarcode: (salesChannelId: string, barcode: string) =>
      ["product-by-barcode", salesChannelId, barcode] as const,
  },
  orders: {
    all: ["orders"] as const,
    list: (options?: UseQueryOrdersOptions) =>
      ["orders", "list", options ?? {}] as const,
    detail: (orderId: string) => ["order", orderId] as const,
    // Under the detail key, so refreshing the order refreshes this too.
    changes: (orderId: string) => ["order", orderId, "changes"] as const,
    // The sidebar badge's scan.
    recent: ["orders", "recent"] as const,
    // An open register's orders, from the moment it opened.
    session: (openedAt: string | undefined) => ["orders", "session", openedAt ?? null] as const,
  },
  // Parked sales. Any surviving draft is an unfinished sale, so the list is unfiltered
  // beyond the sales channel — see docs/draft-orders/02-domain-model.md.
  draftOrders: {
    all: ["draft-orders"] as const,
    list: (salesChannelId?: string) =>
      ["draft-orders", "list", salesChannelId ?? null] as const,
    count: (salesChannelId?: string) =>
      ["draft-orders", "count", salesChannelId ?? null] as const,
  },
  inventoryKitItems: (
    inventoryItemIds?: string[],
    kitVariantInventoryItems?: unknown
  ) => ["inventory-kit-items", inventoryItemIds, kitVariantInventoryItems] as const,
};
