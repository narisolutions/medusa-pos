import { logger, safeStringify } from "@/utils/logger";
import { useState, useEffect, useCallback } from "react";
import { AdminOrder } from "@medusajs/types";
import { buildReceipt, buildReceiptPDF, ReceiptData, DEFAULT_RECEIPT_LABELS, getReprintedAt, getSoldAt, isOrderUnpaid } from "@/utils/pos/receipt";
import { soldDiscountPerUnit } from "@/utils/pos/pricing";
import { useTranslation } from "@/i18n";
import { toast } from "sonner";
import storage from "@/utils/storage";
import { Printer } from "@/components/settings/printer/hooks";
import { getTauriInvokeErrorMessage, getOrderCurrency } from "@/utils/helpers";
import { openDownloadsFolder } from "@/utils/downloads";
import { useQueryStore } from "@/hooks/queries/useQueryStore";
import {
  getBrandName,
  getLogoUrl,
  getStoreAddress,
  getStoreAddress2,
  getStorePhone,
  getGuestCustomerEmail,
  getTransferCounterparty,
  getBankDetails,
} from "@/utils/settings/store/metadata";
import { buildHandoffPayload, encodeHandoffUrl } from "@/utils/pos/handoff";
import schemas from "@/utils/schemas";
import { buildHandoffTicketText } from "@/utils/pos/handoff/ticket";
import { buildPostSaleSlipText, type PostSaleSlip } from "@/utils/pos/receipt/post-sale-slip";
import { isChangedAfterSale, netOfReturns } from "@/utils/pos/post-sale";
import { toNumber } from "@/utils/pos/pricing";
import type { PrinterEncoding } from "@/utils/pos/receipt/printer-encoding";
import {
  getOrderPaymentMethodLabel,
  getOrderPaymentMethodType,
  getOrderSaleTotal,
} from "@/utils/pos/payment";

const usePrinterService = () => {
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const { data: store } = useQueryStore();
  const { t } = useTranslation();

  const loadPrinters = useCallback(async () => {
    try {
      const stored = await storage.getItem<Printer[]>("printers");
      if (stored) {
        setPrinters(stored);
      }
    } catch (error) {
      void logger.error(`Failed to load printers: ${safeStringify(error)}`);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) loadPrinters();
    });
    return () => {
      cancelled = true;
    };
  }, [loadPrinters]);

  const getDefaultPrinter = useCallback((): Printer | null => {
    return printers.find((printer) => printer.isDefault) || null;
  }, [printers]);

  const savePrinters = async (printersToSave: Printer[]) => {
    try {
      await storage.setItem("printers", printersToSave);
      setPrinters(printersToSave);
    } catch (error) {
      void logger.error(`Failed to save printers: ${safeStringify(error)}`);
      throw new Error("Failed to save printer configuration");
    }
  };

  const printReceiptText = useCallback(
    async (receiptText: string, printer?: Printer) => {
      const targetPrinter = printer || getDefaultPrinter();

      if (!targetPrinter) {
        throw new Error(
          "No printer specified and no default printer configured"
        );
      }

      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("print_receipt", {
          connectionType: targetPrinter.connectionType,
          address: targetPrinter.address,
          port: targetPrinter.port || null,
          vendorId: targetPrinter.vendorId ?? null,
          productId: targetPrinter.productId ?? null,
          receiptData: receiptText,
          companyName: getBrandName(store) || "POS",
        });
        return { success: true, message: "Receipt printed successfully" };
      } catch (error) {
        const errorMessage = getTauriInvokeErrorMessage(
          error,
          "Failed to print receipt"
        );
        void logger.error(`Print error: ${safeStringify(errorMessage)}`);
        throw new Error(errorMessage);
      }
    },
    [getDefaultPrinter, store]
  );

  const openCashDrawer = useCallback(
    async (printer?: Printer) => {
      const targetPrinter = printer || getDefaultPrinter();

      if (!targetPrinter) {
        throw new Error(
          "No printer specified and no default printer configured"
        );
      }

      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("open_cash_drawer", {
          connectionType: targetPrinter.connectionType,
          address: targetPrinter.address,
          port: targetPrinter.port || null,
          vendorId: targetPrinter.vendorId ?? null,
          productId: targetPrinter.productId ?? null,
        });
        return { success: true };
      } catch (error) {
        const errorMessage = getTauriInvokeErrorMessage(
          error,
          "Failed to open cash drawer"
        );
        void logger.error(`Cash drawer error: ${safeStringify({ printer: targetPrinter.name, detail: errorMessage })}`);
        throw new Error(errorMessage);
      }
    },
    [getDefaultPrinter]
  );

  // Helper function to build receipt data from order
  const buildReceiptDataFromOrder = useCallback((order: AdminOrder): ReceiptData => {
    // After a return, exchange or added items the receipt is what the customer
    // now has: lines net of returns, and the order's current totals.
    const changed = isChangedAfterSale(order);
    const receiptLines = changed ? netOfReturns(order.items || []) : order.items || [];

    // Map items, computing discount_total per item from metadata
    const mappedReceiptItems = receiptLines.map((item) => {
      const itemMeta = item.metadata as
        | {
            item_discount?: { type: "amount" | "percent"; value: number };
            original_unit_price?: number;
          }
        | undefined;
      let itemDiscountAmount = 0;
      if (itemMeta?.item_discount) {
        const qty = item.quantity || 1;
        itemDiscountAmount =
          soldDiscountPerUnit(itemMeta.item_discount, itemMeta.original_unit_price, item.unit_price ?? 0) * qty;
      }
      return {
        ...item,
        discount_total: itemDiscountAmount > 0 ? itemDiscountAmount : (item.discount_total || 0),
      };
    });

    // Sum item-level discounts
    const itemDiscountsTotal = mappedReceiptItems.reduce(
      (acc, item) => acc + (item.discount_total || 0),
      0
    );

    const subtotal = order.subtotal || 0;
    const tax = order.tax_total || 0;
    // Sale value, not order.total — a refund credit line drives that to 0.
    // A changed order is worth the goods the customer still has.
    const total = changed
      ? mappedReceiptItems.reduce(
          (sum, item) =>
            sum +
            (item.total !== undefined && item.total !== null
              ? toNumber(item.total)
              : toNumber(item.unit_price) * toNumber(item.quantity)),
          0
        )
      : getOrderSaleTotal(order);
    const discount = (order.discount_total || 0) + itemDiscountsTotal;
    const cashPaid: number = typeof order.metadata?.cash_paid === "number"
      ? order.metadata.cash_paid
      : 0;
    // Cash-rounding markets: the rounded amount actually collected (if stamped).
    // Change and the rounding line are computed against this, not the exact total.
    const cashCollected: number | null =
      typeof order.metadata?.cash_collected === "number"
        ? order.metadata.cash_collected
        : null;
    const cashDue = cashCollected ?? total;
    
    const paymentMethodLabel = getOrderPaymentMethodLabel(order, store);
    const isCashMethod = getOrderPaymentMethodType(order, store) === "cash";

    // Order is delivered but payment is outstanding (pay later) — render an
    // "amount due" receipt instead of amount-paid/change.
    const isUnpaid = isOrderUnpaid(order);

    const bank = isUnpaid ? getBankDetails(store) : undefined;

    // The cash handed over and its change belong to the original sale only.
    const amountPaid: number = isUnpaid
      ? 0
      : changed
        ? toNumber(order.summary?.paid_total)
        : isCashMethod && cashPaid > 0
          ? cashPaid
          : total;

    const change: number =
      !isUnpaid && !changed && isCashMethod && cashPaid > 0
        ? Math.max(0, cashPaid - cashDue)
        : 0;

    // Signed cash-rounding adjustment (cashDue − total); shown as its own receipt
    // line so Total, Rounding, Amount Paid and Change reconcile exactly.
    const cashRounding: number | undefined =
      !isUnpaid && !changed && isCashMethod && cashCollected != null && cashCollected !== total
        ? cashCollected - total
        : undefined;

    return {
      storeName: store?.name ?? "POS",
      companyName: getBrandName(store) || "POS",
      storeAddress: getStoreAddress(store) ?? "",
      storeAddress2: getStoreAddress2(store) ?? undefined,
      storePhone: getStorePhone(store) ?? "",
      orderDisplayId: order.display_id?.toString() || "N/A",
      customerEmail: order.email || order.customer?.email || undefined,
      customerName:
        order.customer?.first_name && order.customer?.last_name
          ? `${order.customer.first_name} ${order.customer.last_name}`.trim()
          : undefined,
      guestEmail: getGuestCustomerEmail(store),
      items: mappedReceiptItems,
      subtotal,
      tax,
      discount,
      total,
      currency: getOrderCurrency(order),
      paymentMethod: paymentMethodLabel,
      amountPaid,
      // Any refund, not only after a return: a reprint must not read as fully paid.
      refunded: toNumber(order.summary?.refunded_total) || undefined,
      change,
      cashRounding,
      isUnpaid,
      amountDue: isUnpaid ? total : undefined,
      bankDetails: bank && {
        beneficiary: bank.beneficiary,
        accounts: bank.accounts.map((a) => ({ bankName: a.bank_name, iban: a.iban, swift: a.swift })),
      },
      soldAt: getSoldAt(order),
    };
  }, [store]);

  const getReceiptLabels = useCallback(() => ({
    ...DEFAULT_RECEIPT_LABELS,
    title: t("receipt.title"),
    billTitle: t("receipt.title_bill"),
    date: t("receipt.date"),
    time: t("receipt.time"),
    order: t("receipt.order"),
    customer: t("receipt.customer"),
    customerGuest: t("receipt.customer_guest"),
    name: t("receipt.name"),
    email: t("receipt.email"),
    items: t("receipt.items"),
    orderTotals: t("receipt.order_totals"),
    subtotal: t("receipt.subtotal"),
    discount: t("receipt.discount"),
    vat: t("receipt.vat"),
    total: t("receipt.total"),
    rounding: t("receipt.rounding"),
    paymentMethod: t("receipt.payment_method"),
    amountPaid: t("receipt.amount_paid"),
    refunded: t("receipt.slip.refunded"),
    change: t("receipt.change"),
    amountDue: t("receipt.amount_due"),
    unpaid: t("receipt.unpaid"),
    payTo: t("receipt.pay_to"),
    bank: t("receipt.bank"),
    iban: t("receipt.iban"),
    swift: t("receipt.swift"),
    reference: t("receipt.reference"),
    thankYou: t("receipt.thank_you"),
    reprintedOn: t("receipt.reprinted_on"),
  }), [t]);

  const printOrderReceipt = useCallback(
    async (
      order: AdminOrder,
      options?: { reprint?: boolean },
    ) => {
      const printer: Printer | null = getDefaultPrinter() || null;

      if (!printer) {
        throw new Error("No printer specified and no default printer configured");
      }

      try {
        const receiptData: ReceiptData = {
          ...buildReceiptDataFromOrder(order),
          ...(options?.reprint ? { reprintedAt: getReprintedAt(order) } : { soldAt: undefined }),
        };
        const paperWidth = printer.paperWidth ?? "80mm";
        const encoding = (printer as Printer & { encoding?: string }).encoding as import("@/utils/pos/receipt/printer-encoding").PrinterEncoding ?? "translit";
        const receiptText = buildReceipt(receiptData, paperWidth, getReceiptLabels(), encoding);
        await printReceiptText(receiptText, printer);

        return { success: true, receiptData };
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Failed to print receipt";
        void logger.error(`Failed to print receipt: ${safeStringify({ printer: printer.name, detail: errorMessage, error })}`);

        throw error;
      }
    },
    [getDefaultPrinter, printReceiptText, buildReceiptDataFromOrder, getReceiptLabels]
  );

  /** The customer's paper for a return, exchange or added items. */
  const printPostSaleSlip = useCallback(
    async (slip: PostSaleSlip) => {
      const printer = getDefaultPrinter();
      if (!printer) {
        throw new Error("No printer specified and no default printer configured");
      }
      const encoding = (printer as Printer & { encoding?: PrinterEncoding }).encoding ?? "translit";
      const text = buildPostSaleSlipText(slip, {
        labels: {
          title: {
            return: t("receipt.slip.title_return"),
            exchange: t("receipt.slip.title_exchange"),
            add: t("receipt.slip.title_add"),
          },
          date: t("receipt.date"),
          time: t("receipt.time"),
          order: t("receipt.order"),
          items: t("receipt.items"),
          back: t("receipt.slip.back"),
          out: t("receipt.slip.out"),
          restock: t("receipt.slip.restock"),
          damaged: t("receipt.slip.damaged"),
          comingBack: t("receipt.slip.coming_back"),
          goingOut: t("receipt.slip.going_out"),
          paymentMethod: t("receipt.payment_method"),
          customerPaid: t("receipt.slip.customer_paid"),
          refunded: t("receipt.slip.refunded"),
          owed: t("receipt.slip.owed"),
          even: t("receipt.slip.even"),
          footer: t("receipt.slip.footer"),
        },
        headerLines: [
          getBrandName(store) || "POS",
          store?.name ?? "",
          getStoreAddress(store) ?? "",
          getStoreAddress2(store) ?? "",
        ].filter(Boolean),
        paperWidth: printer.paperWidth ?? "80mm",
        encoding,
      });
      await printReceiptText(text, printer);
    },
    [getDefaultPrinter, printReceiptText, store, t]
  );

  /**
   * Transfer hand-off ticket: human-readable section plus the QR the receiving
   * till scans. Deterministic from the order, so a reprint is safe.
   */
  const printHandoffTicket = useCallback(
    async (order: AdminOrder, printer?: Printer) => {
      const targetPrinter = printer || getDefaultPrinter();

      if (!targetPrinter) {
        throw new Error("No printer specified and no default printer configured");
      }

      try {
        const encoding =
          (targetPrinter as Printer & { encoding?: PrinterEncoding }).encoding ?? "translit";

        const ticketText = buildHandoffTicketText(order, {
          labels: {
            title: t("handoff.title"),
            banner: t("handoff.banner"),
            date: t("receipt.date"),
            time: t("receipt.time"),
            order: t("receipt.order"),
            counterparty: t("handoff.counterparty"),
            items: t("receipt.items"),
            total: t("receipt.total"),
            footer: t("handoff.footer"),
          },
          headerLines: [
            getBrandName(store) || "POS",
            store?.name ?? "",
            getStoreAddress(store) ?? "",
            getStoreAddress2(store) ?? "",
          ].filter(Boolean),
          counterpartyName: getTransferCounterparty(store),
          paperWidth: targetPrinter.paperWidth ?? "80mm",
          encoding,
        });

        const payload = buildHandoffPayload(order);

        // The QR is unreadable on paper, so a malformed payload would only be
        // discovered at the receiving till. Fail here instead — the usual cause
        // is an order fetched without the fields the payload needs.
        const validation = schemas.handoffPayload.safeParse(payload);
        if (!validation.success) {
          const detail = validation.error.issues
            .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
            .join("; ");
          void logger.error(`Hand-off payload rejected before printing: ${detail}`);
          throw new Error(t("handoff.payload_invalid"));
        }

        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("print_handoff_ticket", {
          connectionType: targetPrinter.connectionType,
          address: targetPrinter.address,
          port: targetPrinter.port || null,
          vendorId: targetPrinter.vendorId ?? null,
          productId: targetPrinter.productId ?? null,
          ticketText,
          // URL form, not raw JSON: base64url is ASCII, so a wedge scanner
          // cannot mangle a Georgian name on the way in.
          qrPayload: encodeHandoffUrl(payload),
          paperWidth: targetPrinter.paperWidth ?? "80mm",
          companyName: getBrandName(store) || "POS",
        });

        return { success: true, payload };
      } catch (error) {
        const errorMessage = getTauriInvokeErrorMessage(
          error,
          "Failed to print transfer ticket"
        );
        void logger.error(`Hand-off ticket print failed: ${safeStringify(errorMessage)}`);
        throw new Error(errorMessage);
      }
    },
    [getDefaultPrinter, store, t]
  );

  const downloadReceiptAsPDF = useCallback(
    async (order: AdminOrder): Promise<void> => {
      try {
        const receiptData = buildReceiptDataFromOrder(order);
        const defaultPrinter = getDefaultPrinter();
        const pdfBytes = await buildReceiptPDF(receiptData, defaultPrinter?.paperWidth ?? "80mm", getReceiptLabels());

        // Generate filename
        const orderId = order.display_id?.toString() || "N/A";
        const timestamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
        const isBill = receiptData.isUnpaid === true;
        const filename = `${isBill ? "bill" : "receipt"}-${orderId}-${timestamp}.pdf`;

        // Save PDF to Downloads folder
        const fs = await import("@tauri-apps/plugin-fs");
        await fs.writeFile(filename, pdfBytes, {
          baseDir: fs.BaseDirectory.Download,
        });

        toast.success(t(isBill ? "printer_service.bill_saved_success" : "printer_service.receipt_saved_success", { filename }), {
          description: t("printer_service.saved_to_downloads"),
          action: {
            label: t("printer_service.open_folder_button"),
            onClick: () => openDownloadsFolder(filename),
          },
        });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Failed to download receipt";
        void logger.error(`Failed to download receipt as PDF: ${errorMessage} ${safeStringify(error)}`);
        toast.error(t("printer_service.save_pdf_error_title"), {
          description: t("printer_service.save_pdf_error_message"),
        });
        throw error;
      }
    },
    [buildReceiptDataFromOrder, getDefaultPrinter, getReceiptLabels, t]
  );

  /**
   * What the default printer would print for this receipt: the same text, paper width
   * and encoding, and the store logo the print job puts above it (or, without a logo,
   * the brand name the job prints instead).
   */
  const buildReceiptPreview = useCallback(
    (data: ReceiptData) => {
      const printer = getDefaultPrinter();
      const paperWidth = printer?.paperWidth ?? "80mm";
      const encoding = (printer as (Printer & { encoding?: PrinterEncoding }) | null)?.encoding ?? "translit";
      return {
        text: buildReceipt(data, paperWidth, getReceiptLabels(), encoding),
        paperWidth,
        logoSrc: getLogoUrl(store) ?? null,
        companyName: getBrandName(store) || "POS",
      };
    },
    [getDefaultPrinter, getReceiptLabels, store]
  );

  return {
    printers,
    isLoading,
    getDefaultPrinter,
    printReceiptText,
    printOrderReceipt,
    buildReceiptDataFromOrder,
    buildReceiptPreview,
    printHandoffTicket,
    printPostSaleSlip,
    downloadReceiptAsPDF,
    openCashDrawer,
    savePrinters,
    refreshPrinters: loadPrinters,
  };
};

export { usePrinterService };
