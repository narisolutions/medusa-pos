import type { AdminDraftOrder, AdminOrder } from "@medusajs/types";
import { getSdk } from "@/config/medusa";
import { t } from "@/i18n";
import { isNotFoundError, isUnanswered } from "@/utils/helpers";
import { logger, safeStringify } from "@/utils/logger";
import { metadataUpdate, stableStringify } from "@/utils/pos/draft-order/sync";

/** What a sale needs to be paid, whether it is read as a draft or as the order it became. */
const SAVED_SALE_FIELDS = "display_id,status,payment_status,created_at,total,metadata";

/**
 * Rewritten by every checkout attempt, so none is left from an earlier one. payment_method
 * is only the cashier's selection: the provider is recorded on the payment session.
 */
const CHECKOUT_METADATA_KEYS = [
  "payment_method",
  "cash_paid",
  "cash_collected",
  "pay_later",
  "pay_later_method",
];

/** Sales this till asked to convert: only their orders may be paid as if nothing happened. */
const attempted = new Set<string>();

class SaleAlreadySavedError extends Error {
  constructor(displayId?: number) {
    super(t("checkout.sale_already_saved", { displayId }));
    this.name = "SaleAlreadySavedError";
  }
}

/** The order a parked sale became (it keeps its id), or null while it is still parked. */
async function findSavedOrder(saleId: string, fields = SAVED_SALE_FIELDS): Promise<AdminOrder | null> {
  const { order } = await getSdk().admin.order.retrieve(saleId, { fields });
  return order.status === "draft" ? null : order;
}

/**
 * The order to carry on with after a conversion whose answer was lost. Null when there is
 * none or it can't be looked up; throws when it isn't this till's to pay.
 */
async function findUnfinishedOrder(saleId: string, fields?: string): Promise<AdminOrder | null> {
  let order: AdminOrder | null;
  try {
    order = await findSavedOrder(saleId, fields);
  } catch (error) {
    void logger.warn(`Could not check whether the sale became an order: ${safeStringify(error)}`);
    return null;
  }
  if (!order) return null;
  if (attempted.has(saleId) && order.payment_status === "not_paid" && order.status !== "canceled") {
    return order;
  }
  throw new SaleAlreadySavedError(order.display_id);
}

async function convertSale(saleId: string): Promise<AdminOrder> {
  const triedBefore = attempted.has(saleId);
  attempted.add(saleId);
  try {
    const { order } = await getSdk().admin.draftOrder.convertToOrder(saleId);
    return order;
  } catch (error) {
    if (!triedBefore && !isUnanswered(error)) attempted.delete(saleId);
    const order = await findUnfinishedOrder(saleId);
    if (!order) throw error;
    return order;
  }
}

const checkoutMetadata = (
  current: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown>
): Record<string, unknown> => ({
  ...Object.fromEntries(
    Object.entries(current ?? {}).filter(([key]) => !CHECKOUT_METADATA_KEYS.includes(key))
  ),
  ...patch,
});

/**
 * Writes the checkout's metadata on the sale and turns it into an order. When an earlier
 * try did that but its answer was lost, returns the same order instead of failing.
 */
async function saveSaleAsOrder(
  saleId: string,
  patch: Record<string, unknown>
): Promise<{ sale: AdminDraftOrder | AdminOrder; order: AdminOrder }> {
  const sdk = getSdk();

  let sale: AdminDraftOrder;
  try {
    ({ draft_order: sale } = await sdk.admin.draftOrder.retrieve(saleId));
  } catch (error) {
    const order = isNotFoundError(error) ? await findUnfinishedOrder(saleId) : null;
    if (!order) throw error;
    // This try may pay another way than the one that made the order.
    try {
      await sdk.admin.order.update(saleId, {
        metadata: metadataUpdate(order.metadata, checkoutMetadata(order.metadata, patch)),
      });
    } catch (metadataError) {
      void logger.warn(`Checkout details were not saved on the order: ${safeStringify(metadataError)}`);
    }
    return { sale: order, order };
  }

  const metadata = checkoutMetadata(sale.metadata, patch);
  if (stableStringify(metadata) !== stableStringify(sale.metadata ?? {})) {
    await sdk.admin.draftOrder.update(saleId, { metadata: metadataUpdate(sale.metadata, metadata) });
  }
  return { sale, order: await convertSale(saleId) };
}

export { SaleAlreadySavedError, findSavedOrder, findUnfinishedOrder, saveSaleAsOrder };
