import { getSdk } from "@/config/medusa";
import { logger, safeStringify } from "@/utils/logger";
import { toNumber } from "@/utils/pos/pricing";

type RefundPart = { id: string; amount: number };

type RefundCheck = "made" | "not_made" | "unknown";

const readRefunds = async (orderId: string) => {
  const { order } = await getSdk().admin.order.retrieve(orderId, {
    fields: "id,*payment_collections,*payment_collections.payments,payment_collections.payments.refunds.*",
  });
  return (order.payment_collections ?? [])
    .flatMap((collection) => collection.payments ?? [])
    .flatMap((payment) => (payment.refunds ?? []).map((refund) => ({ ...refund, paymentId: payment.id })));
};

/** The refunds an order has now, to tell a new one from an earlier one of the same amount. */
const readRefundIds = async (orderId: string): Promise<Set<string>> =>
  new Set((await readRefunds(orderId)).map((refund) => refund.id));

/** Whether a refund whose answer was lost was made after all. */
const checkRefund = async (
  orderId: string,
  part: RefundPart,
  before: ReadonlySet<string>
): Promise<RefundCheck> => {
  try {
    const refunds = await readRefunds(orderId);
    const made = refunds.some(
      (refund) =>
        refund.paymentId === part.id &&
        !before.has(refund.id) &&
        Math.abs(toNumber(refund.amount) - part.amount) < 0.005
    );
    return made ? "made" : "not_made";
  } catch (error) {
    void logger.warn(`Could not check whether a refund was made: ${safeStringify(error)}`);
    return "unknown";
  }
};

export { readRefundIds, checkRefund };
export type { RefundPart };
