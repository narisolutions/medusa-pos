import { useNavigate } from "react-router-dom";
import { useState } from "react";
import { useTranslation } from "@/i18n";
import { AdminOrder } from "@medusajs/types";
import { toast } from "sonner";
import {
  handleErrorToast,
  printerIssueStaffHintToast,
} from "@/utils/helpers";
import { downloadFromBackend, openDownloadsFolder } from "@/utils/downloads";
import { getSdk } from "@/config/medusa";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/config/query";
import { usePrinterService } from "@/hooks/printer/usePrinterService";
import { useQueryStore } from "@/hooks/queries/useQueryStore";
import { getOrderChosenProviderId, getOrderPaymentMethodType } from "@/utils/pos/payment";
import { getMethodType } from "@/utils/settings/store/metadata";
import { classifyFulfillment, classifyOrderShippingMethod } from "@/utils/pos/fulfillment";
import { getOrderRefundableTotal } from "@/utils/pos/payment";
import { toNumber } from "@/utils/pos/pricing";
import { getPostSaleOptions, showPostSaleEntry, type PostSaleKind } from "@/utils/pos/post-sale";
import { useQueryOpenOrderChange } from "@/hooks/queries/useQueryOrderChanges";
import { useQueryTerminalStockLocationId } from "@/hooks/queries/useQueryStockLocation";
import { useQueryRegion } from "@/hooks/queries/useQueryRegion";
import { usePostSaleSlip } from "@/hooks/order/usePostSaleSlip";
import type { PostSaleSlipDraft } from "@/utils/pos/receipt/post-sale-slip";
import { getReprintedAt, isOrderUnpaid } from "@/utils/pos/receipt";
import { ROUTES } from "@/router/routes";

// Type for fulfillment with extended properties
type ExtendedFulfillment = Record<string, unknown> & {
  id: string;
  provider?: { id?: string };
  labels?: Array<{
    tracking_number?: string;
    tracking_url?: string;
    label_url?: string;
  }>;
};

/** Email used for checkout / receipts — e.g. fulfill button visibility (includes walk-in guest). */
export function getOrderContactEmail(order: AdminOrder): string | undefined {
  const fromCustomer = order.customer?.email;
  if (fromCustomer && fromCustomer.trim() !== "") return fromCustomer;
  const fromOrder = order.email;
  if (fromOrder && fromOrder.trim() !== "") return fromOrder;
  return undefined;
}

export const useOrder = (order: AdminOrder) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const { printOrderReceipt, printHandoffTicket, downloadReceiptAsPDF, getDefaultPrinter, buildReceiptDataFromOrder, buildReceiptPreview } =
    usePrinterService();
  const [isPrinting, setIsPrinting] = useState(false);
  const [isPrintingTicket, setIsPrintingTicket] = useState(false);
  const { data: store } = useQueryStore();
  // The hand-off ticket only means anything for an internal transfer.
  const isTransferOrder = getOrderPaymentMethodType(order, store) === "transfer";
  // A company paying by bank transfer pays against the backend's A4 invoice, paid or not;
  // unpaid, there is no payment yet, so read the method chosen at checkout.
  const canDownloadInvoice =
    getMethodType(store, getOrderChosenProviderId(order)) === "bank_transfer" && order.status !== "canceled";
  const [isDownloading, setIsDownloading] = useState(false);
  const [isDownloadingInvoice, setIsDownloadingInvoice] = useState(false);
  const [isDownloadingPDF, setIsDownloadingPDF] = useState(false);
  const [isCreatingShipment, setIsCreatingShipment] = useState(false);
  const [isMarkingAsPickedUp, setIsMarkingAsPickedUp] = useState(false);
  const [isFulfillmentDialogOpen, setIsFulfillmentDialogOpen] = useState(false);
  const [isPickupConfirmationOpen, setIsPickupConfirmationOpen] =
    useState(false);
  const [isRecordPaymentOpen, setIsRecordPaymentOpen] = useState(false);
  const [isRefundOpen, setIsRefundOpen] = useState(false);
  const [isPostSaleChooserOpen, setIsPostSaleChooserOpen] = useState(false);
  const [postSaleKind, setPostSaleKind] = useState<PostSaleKind | null>(null);
  // Set straight from a return's result, before the refetched order carries it.
  const [owedAfterChange, setOwedAfterChange] = useState<number | null>(null);
  // The return/exchange slip waits for the refund, so it can say how the money went back.
  const [pendingSlip, setPendingSlip] = useState<PostSaleSlipDraft | null>(null);
  const printSlip = usePostSaleSlip();
  const { data: openChange } = useQueryOpenOrderChange(order.id);
  const { data: stockLocationId } = useQueryTerminalStockLocationId();
  const { data: regionData } = useQueryRegion();

  const fulfillmentStatus = order.fulfillment_status;
  const isNegativeFulfillmentStatus =
    fulfillmentStatus === "canceled" || fulfillmentStatus === "not_fulfilled";

  const fulfillment = order.fulfillments?.[0] as unknown as
    | ExtendedFulfillment
    | undefined;

  // Helper to invalidate order queries
  const invalidateOrderQueries = () => {
    queryClient.invalidateQueries({ queryKey: queryKeys.orders.detail(order.id) });
    queryClient.invalidateQueries({ queryKey: queryKeys.orders.all });
  };

  const handleBackToOrders = () => {
    navigate(ROUTES.orders);
  };

  const isBill = isOrderUnpaid(order);

  const handleReprintReceipt = async () => {
    if (isPrinting) return;
    setIsPrinting(true);
    try {
      await printOrderReceipt(order, { reprint: true });
      toast.success(t(isBill ? "orders.bill_sent_to_printer" : "orders.receipt_sent_to_printer"));
    } catch {
      const printer = getDefaultPrinter();
      if (printer) {
        toast.error(t(isBill ? "orders.bill_did_not_print" : "orders.receipt_did_not_print"), {
          description: printerIssueStaffHintToast(printer.name),
        });
      } else {
        toast.error(t(isBill ? "orders.bill_did_not_print" : "orders.receipt_did_not_print"), {
          description: t("checkout.no_default_printer"),
        });
      }
    } finally {
      setIsPrinting(false);
    }
  };

  const handlePrintHandoffTicket = async () => {
    if (isPrintingTicket) return;
    setIsPrintingTicket(true);
    try {
      await printHandoffTicket(order);
      toast.success(t("handoff.print_success"));
    } catch {
      const printer = getDefaultPrinter();
      toast.error(t("handoff.print_error"), {
        description: printer
          ? printerIssueStaffHintToast(printer.name)
          : t("checkout.no_default_printer"),
      });
    } finally {
      setIsPrintingTicket(false);
    }
  };

  const handleDownloadReceiptPDF = async () => {
    if (isDownloadingPDF) return;

    setIsDownloadingPDF(true);
    try {
      await downloadReceiptAsPDF(order);
    } catch {
      handleErrorToast(t(isBill ? "orders.failed_to_download_bill" : "orders.failed_to_download_receipt"));
    } finally {
      setIsDownloadingPDF(false);
    }
  };

  const handleDownloadShippingLabel = async () => {
    if (isDownloading) return;

    setIsDownloading(true);
    try {
      const { filename } = await downloadFromBackend(`/admin/orders/${order.id}/shipping-label`);
      toast.success(t("orders.shipping_label_downloaded", { filename }), {
        description: t("printer_service.saved_to_downloads"),
        action: {
          label: t("printer_service.open_folder_button"),
          onClick: () => openDownloadsFolder(filename),
        },
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error";
      handleErrorToast(t("orders.failed_to_download_shipping_label", { error: errorMessage }));
    } finally {
      setIsDownloading(false);
    }
  };

  const handleDownloadInvoice = async () => {
    if (isDownloadingInvoice) return;

    setIsDownloadingInvoice(true);
    try {
      const { filename } = await downloadFromBackend(`/admin/orders/${order.id}/invoice`);
      toast.success(t("orders.invoice_downloaded", { filename }), {
        description: t("printer_service.saved_to_downloads"),
        action: {
          label: t("printer_service.open_folder_button"),
          onClick: () => openDownloadsFolder(filename),
        },
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      handleErrorToast(t("orders.failed_to_download_invoice", { error: errorMessage }));
    } finally {
      setIsDownloadingInvoice(false);
    }
  };

  const handleCreateShipment = async () => {
    if (isCreatingShipment || !fulfillment) return;

    const label = fulfillment.labels?.[0];
    if (!label) {
      handleErrorToast(t("orders.no_shipping_label"));
      return;
    }

    setIsCreatingShipment(true);
    try {
      const sdk = getSdk();
      await sdk.admin.fulfillment.createShipment(fulfillment.id, {
        labels: [
          {
            tracking_number: label.tracking_number || "",
            tracking_url: label.tracking_url || "",
            label_url: label.label_url || "",
          },
        ],
      });

      toast.success(t("orders.shipment_created_success"));
      invalidateOrderQueries();
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error";
      handleErrorToast(t("orders.failed_to_create_shipment", { error: errorMessage }));
    } finally {
      setIsCreatingShipment(false);
    }
  };

  const handleOpenPickupConfirmation = () => {
    if (!fulfillment?.id) {
      handleErrorToast(t("orders.no_fulfillment_found"));
      return;
    }
    setIsPickupConfirmationOpen(true);
  };

  const handleMarkAsPickedUp = async () => {
    if (isMarkingAsPickedUp || !fulfillment?.id) {
      if (!fulfillment?.id) {
        handleErrorToast(t("orders.no_fulfillment_found"));
      }
      return;
    }

    setIsMarkingAsPickedUp(true);
    setIsPickupConfirmationOpen(false);
    try {
      const sdk = getSdk();
      await sdk.admin.order.markAsDelivered(order.id, fulfillment.id);

      toast.success(t("orders.marked_as_picked_up_success"));
      invalidateOrderQueries();
      navigate(ROUTES.orders);
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error";
      handleErrorToast(t("orders.failed_to_mark_as_picked_up", { error: errorMessage }));
    } finally {
      setIsMarkingAsPickedUp(false);
    }
  };

  const firstFulfillment = order.fulfillments?.[0];
  const fulfillmentClass = firstFulfillment
    ? classifyFulfillment(firstFulfillment)
    : null;

  const orderShippingClass = classifyOrderShippingMethod(order);
  const isPickupOrder = orderShippingClass.isPickup || !!fulfillmentClass?.isPickup;

  const canCreateShipment =
    fulfillmentStatus === "fulfilled" &&
    !!fulfillmentClass?.isShipping &&
    !!fulfillment?.labels?.[0];

  const canMarkAsPickedUp =
    fulfillmentStatus === "fulfilled" &&
    !!fulfillmentClass?.isPickup;

  const canDownloadShippingLabel =
    !isPickupOrder &&
    fulfillmentStatus !== "fulfilled" &&
    fulfillmentStatus !== "delivered";

  // Payment is outstanding and the order is not canceled → allow recording it.
  const paymentStatus = order.payment_status;
  const canRecordPayment =
    order.status !== "canceled" &&
    (paymentStatus === "not_paid" ||
      paymentStatus === "awaiting" ||
      paymentStatus === "requires_action" ||
      paymentStatus === "partially_authorized" ||
      paymentStatus === "partially_captured");

  // Only captured money can be given back — Medusa caps a refund at
  // (captures - refunds), so an unpaid order has nothing refundable.
  const refundableTotal = getOrderRefundableTotal(order);
  const canRefund = order.status !== "canceled" && refundableTotal > 0;

  const postSaleOptions = getPostSaleOptions(order, {
    hasOpenChange: !!openChange,
    hasStockLocation: !!stockLocationId,
    tillCurrency: regionData?.defaultRegion?.currency_code,
  });
  const canPostSale = showPostSaleEntry(postSaleOptions);
  const handleChoosePostSale = (kind: PostSaleKind) => {
    setIsPostSaleChooserOpen(false);
    setPostSaleKind(kind);
  };

  // What the customer is owed after a return or exchange; the refund is locked to it.
  const pendingDifference = toNumber(order.summary?.pending_difference);
  const lockedRefundAmount =
    owedAfterChange ?? (pendingDifference < 0 ? -pendingDifference : undefined);

  const handleChangeApplied = (outstanding: number, slip: PostSaleSlipDraft) => {
    if (outstanding < 0) {
      setOwedAfterChange(-outstanding);
      setPendingSlip(slip);
      setIsRefundOpen(true);
    }
  };

  const handleRefunded = (amount: number, method: string) => {
    if (pendingSlip) {
      printSlip({ ...pendingSlip, settlement: { direction: "refund", amount, method } });
      setPendingSlip(null);
    }
  };

  // The slip stays pending if the dialog is closed unrefunded, so a refund made
  // later from the Refund button still prints it.
  const handleCloseRefund = () => {
    setIsRefundOpen(false);
    setOwedAfterChange(null);
  };

  // Built when asked for, so it shows the order as it is now with today's printer settings.
  const getReceiptPreview = () => buildReceiptPreview({ ...buildReceiptDataFromOrder(order), reprintedAt: getReprintedAt(order) });

  return {
    getReceiptPreview,
    isBill,
    handleBackToOrders,
    handleReprintReceipt,
    handlePrintHandoffTicket,
    handleDownloadShippingLabel,
    handleDownloadInvoice,
    canDownloadInvoice,
    isDownloadingInvoice,
    handleCreateShipment,
    handleOpenPickupConfirmation,
    handleMarkAsPickedUp,
    isPrinting,
    isPrintingTicket,
    isTransferOrder,
    isDownloading,
    isDownloadingPDF,
    isCreatingShipment,
    isMarkingAsPickedUp,
    canCreateShipment,
    canMarkAsPickedUp,
    canDownloadShippingLabel,
    canRecordPayment,
    isNegativeFulfillmentStatus,
    isFulfillmentDialogOpen,
    setIsFulfillmentDialogOpen,
    isPickupConfirmationOpen,
    setIsPickupConfirmationOpen,
    isRecordPaymentOpen,
    setIsRecordPaymentOpen,
    canRefund,
    refundableTotal,
    isRefundOpen,
    setIsRefundOpen,
    canPostSale,
    postSaleOptions,
    isPostSaleChooserOpen,
    setIsPostSaleChooserOpen,
    postSaleKind,
    setPostSaleKind,
    handleChoosePostSale,
    lockedRefundAmount,
    handleChangeApplied,
    handleRefunded,
    handleCloseRefund,
    handleDownloadReceiptPDF,
  };
};
