import { describe, it, expect } from "vitest";
import { buildReceiptDoc, buildReceiptPDF, DEFAULT_RECEIPT_LABELS, getReprintedAt, getSoldAt, isOrderUnpaid, type ReceiptData } from "@/utils/pos/receipt";
import { formatDateOnly, formatDateTime } from "@/utils/settings/preferences";

const base: ReceiptData = {
  storeName: "Store",
  companyName: "Shop LLC",
  storeAddress: "1 Main St",
  orderDisplayId: "1234",
  items: [{ title: "Saperavi", unit_price: 30, quantity: 2 }],
  subtotal: 50.85,
  tax: 9.15,
  total: 60,
  currency: "GEL",
  paymentMethod: "Bank transfer",
};

const bankDetails = { beneficiary: "Shop LLC", accounts: [{ bankName: "City Bank", iban: "GE29NB0000000101904917" }] };

const rowsOf = (data: ReceiptData) =>
  (buildReceiptDoc(data).paymentRows ?? []).map((row) => ({
    label: row.label,
    value: "value" in row ? row.value : row.amount,
  }));

describe("receipt bank details", () => {
  it("print on an unpaid receipt after the amount due, with the order number as reference", () => {
    expect(rowsOf({ ...base, isUnpaid: true, amountDue: 60, bankDetails })).toEqual([
      { label: DEFAULT_RECEIPT_LABELS.paymentMethod, value: "Bank transfer" },
      { label: DEFAULT_RECEIPT_LABELS.amountDue, value: 60 },
      { label: "Pay to", value: "Shop LLC" },
      { label: "Bank", value: "City Bank" },
      { label: "IBAN", value: "GE29NB0000000101904917" },
      { label: "Reference", value: "#1234" },
    ]);
  });

  it("leave out what was not set, but never the IBAN and reference", () => {
    const labels = rowsOf({ ...base, isUnpaid: true, bankDetails: { accounts: [{ iban: "GE29NB0000000101904917" }] } }).map(
      (row) => row.label
    );
    expect(labels).toEqual(["Payment Method", "Amount Due", "IBAN", "Reference"]);
  });

  it("list every account, main first, under one payee and one reference", () => {
    const twoBanks = {
      beneficiary: "Shop LLC",
      accounts: [
        { bankName: "City Bank", iban: "GE29NB0000000101904917" },
        { bankName: "Bay Bank", iban: "GE60BG0000000549780308", swift: "BAGAGE22" },
      ],
    };
    expect(rowsOf({ ...base, isUnpaid: true, amountDue: 60, bankDetails: twoBanks }).slice(2)).toEqual([
      { label: "Pay to", value: "Shop LLC" },
      { label: "Bank", value: "City Bank" },
      { label: "IBAN", value: "GE29NB0000000101904917" },
      { label: "Bank", value: "Bay Bank" },
      { label: "IBAN", value: "GE60BG0000000549780308" },
      { label: "SWIFT", value: "BAGAGE22" },
      { label: "Reference", value: "#1234" },
    ]);
  });

  it("never print on a paid receipt", () => {
    const labels = rowsOf({ ...base, amountPaid: 60, bankDetails }).map((row) => row.label);
    expect(labels).toEqual(["Payment Method", "Amount Paid"]);
  });
});

describe("receipt payment method", () => {
  it("is left out when the order has none recorded, rather than guessed", () => {
    const labels = rowsOf({ ...base, paymentMethod: "", isUnpaid: true }).map((row) => row.label);
    expect(labels).toEqual(["Amount Due"]);
  });
});

describe("receipt title", () => {
  it("is the receipt's once paid, and a bill while payment is outstanding", () => {
    expect(buildReceiptDoc(base).title).toBe(DEFAULT_RECEIPT_LABELS.title);
    expect(buildReceiptDoc({ ...base, isUnpaid: true, amountDue: 60 }).title).toBe(DEFAULT_RECEIPT_LABELS.billTitle);
  });
});

describe("isOrderUnpaid", () => {
  it("is true while payment is outstanding, including a pay-later order", () => {
    expect(isOrderUnpaid({ payment_status: "not_paid" })).toBe(true);
    expect(isOrderUnpaid({ payment_status: "awaiting" })).toBe(true);
    expect(isOrderUnpaid({ payment_status: "authorized", metadata: { pay_later: true } })).toBe(true);
  });

  it("is false once paid, and on a partly paid order", () => {
    expect(isOrderUnpaid({ payment_status: "captured" })).toBe(false);
    expect(isOrderUnpaid({ payment_status: "captured", metadata: { pay_later: true } })).toBe(false);
    expect(isOrderUnpaid({ payment_status: "partially_captured" })).toBe(false);
  });
});

describe("receipt PDF title", () => {
  const pdfText = async (data: ReceiptData) => new TextDecoder("latin1").decode(await buildReceiptPDF(data));

  it("reads BILL while payment is outstanding, like the printed one", async () => {
    const unpaid = await pdfText({ ...base, isUnpaid: true, amountDue: 60 });
    expect(unpaid).toContain("(BILL)");
    expect(unpaid).not.toContain("(SALES RECEIPT)");
    expect(await pdfText({ ...base, amountPaid: 60 })).toContain("(SALES RECEIPT)");
  });
});

describe("receipt PDF page", () => {
  const PT_PER_MM = 72 / 25.4;
  const drawn = async (data: ReceiptData, paper: "80mm" | "57mm", labels = DEFAULT_RECEIPT_LABELS) => {
    const pdf = new TextDecoder("latin1").decode(await buildReceiptPDF(data, paper, labels));
    const ys = [...pdf.matchAll(/([\d.-]+) ([\d.-]+) Td/g)].map((match) => Number(match[2]));
    const height = Number(/MediaBox \[0 0 [\d.]+ ([\d.]+)/.exec(pdf)?.[1]);
    return { pdf, lowest: Math.min(...ys), height };
  };
  const bottles = (count: number) => ({
    ...base,
    items: Array.from({ length: count }, (_, i) => ({ title: `Wine ${i}`, unit_price: 30, quantity: 1 })),
  });

  it.each(["80mm", "57mm"] as const)("is long enough for every line on %s paper", async (paper) => {
    for (const count of [1, 10, 12, 60]) {
      const { pdf, lowest } = await drawn(bottles(count), paper);
      expect(pdf).toContain("(Thank you");
      expect(lowest).toBeGreaterThan(0);
    }
  });

  it("is no longer than a short receipt needs", async () => {
    const { height, lowest } = await drawn(bottles(1), "80mm");
    expect(lowest).toBeLessThan(20 * PT_PER_MM);
    expect(height).toBeLessThan(200 * PT_PER_MM);
  });

  const georgian = {
    ...base,
    storeName: "Café",
    items: [{ title: "საფერავი Reserve 2019", unit_price: 30, quantity: 1 }],
  };
  /** The letters the PDF's own character map gives its Georgian text, whatever the glyph ids. */
  const mapped = (pdf: string, text: string) =>
    [...text].every((letter) => pdf.toLowerCase().includes(`<${letter.charCodeAt(0).toString(16).padStart(4, "0")}>`));

  it("writes Georgian in Georgian letters, from a font inside the file", async () => {
    const { pdf } = await drawn(georgian, "80mm", { ...DEFAULT_RECEIPT_LABELS, date: "თარიღი" });
    expect(pdf).toContain("/FontFile2");
    expect(mapped(pdf, "საფერავითარიღი")).toBe(true);
    expect(pdf.toLowerCase()).not.toContain("saperavi");
    expect(pdf).toContain("( Reserve 2019");
    expect(pdf).toContain("(Café)");
  });

  it("keeps every letter of a Polish name, without the marks the font lacks", async () => {
    const { pdf } = await drawn({ ...base, paymentMethod: "Płatność" }, "80mm");
    expect(pdf).toContain("(Platnosc)");
  });

  it("carries no extra font when nothing on it is Georgian", async () => {
    const { pdf } = await drawn(bottles(1), "80mm");
    expect(pdf).not.toContain("/FontFile2");
  });

  it("puts a value under its label when the two don't fit side by side", async () => {
    const rowGap = async (paymentMethod: string) => {
      const { pdf } = await drawn({ ...base, paymentMethod }, "57mm");
      const y = (text: string) => Number(new RegExp(`([\\d.-]+) Td\\n\\(${text}\\)`).exec(pdf)?.[1]);
      return y("Payment Method:") - y(paymentMethod);
    };
    expect(await rowGap("Cash")).toBe(0);
    expect(await rowGap("Corporate card on account")).toBeGreaterThan(0);
  });
});

describe("receipt date", () => {
  const sold = new Date(2026, 9, 5, 14, 30);
  const dateRow = (data: ReceiptData) =>
    buildReceiptDoc(data).metaRows?.find((row) => row.label === DEFAULT_RECEIPT_LABELS.date)?.value;

  it("is the sale's on a reprint, with the reprint's own date and time in small print", () => {
    const reprintedAt = new Date(2026, 11, 3, 9, 15);
    const data = { ...base, soldAt: sold.toISOString(), reprintedAt };
    expect(dateRow(data)).toBe(formatDateOnly(sold));
    expect(buildReceiptDoc(data).footerLines).toEqual([
      DEFAULT_RECEIPT_LABELS.thankYou,
      `Reprinted on ${formatDateTime(reprintedAt)}`,
    ]);
  });

  it("is today's on a first print, with no reprint line", () => {
    expect(dateRow(base)).toBe(formatDateOnly(new Date()));
    expect(buildReceiptDoc(base).footerLines).toEqual([DEFAULT_RECEIPT_LABELS.thankYou]);
  });

  it("is the sale's in the PDF too", async () => {
    const pdf = new TextDecoder("latin1").decode(await buildReceiptPDF({ ...base, soldAt: sold.toISOString() }));
    expect(pdf).toContain(`(${formatDateOnly(sold)})`);
  });
});

describe("when an order was sold", () => {
  const paid = (...captured: (string | null)[]) => ({
    created_at: "2026-10-01T10:00:00Z",
    payment_collections: [{ payments: captured.map((captured_at) => ({ captured_at })) }],
  });

  it("is when it was first paid: a parked sale was created days earlier", () => {
    expect(getSoldAt(paid("2026-10-05T10:00:00Z", "2026-10-03T10:00:00Z"))).toBe("2026-10-03T10:00:00Z");
  });

  it("is when the order was made while it is unpaid", () => {
    expect(getSoldAt(paid(null))).toBe("2026-10-01T10:00:00Z");
    expect(getSoldAt({ created_at: "2026-10-01T10:00:00Z" })).toBe("2026-10-01T10:00:00Z");
  });
});

describe("when a print from the order page is a reprint", () => {
  const tillLine = { metadata: { product_title: "Saperavi", variant_sku: null } };
  const webLine = { metadata: {} };

  it("is for an order rung up at the till, whose receipt printed at checkout", () => {
    expect(getReprintedAt({ items: [tillLine] })).toBeInstanceOf(Date);
    expect(getReprintedAt({ items: [tillLine, webLine] })).toBeInstanceOf(Date);
    // A draft made in Medusa Admin and paid at the till: its lines carry nothing of the till's.
    expect(getReprintedAt({ items: [webLine], metadata: { register_session_id: "s1" } })).toBeInstanceOf(Date);
  });

  it("is never for a web order, also one whose cash was taken at the till", () => {
    expect(getReprintedAt({ items: [webLine, { metadata: null }] })).toBeUndefined();
    expect(getReprintedAt({ items: [webLine], metadata: { cash_paid: 50 } })).toBeUndefined();
    expect(getReprintedAt({ items: [{ metadata: { external_item_id: "7" } }] })).toBeUndefined();
    expect(getReprintedAt({})).toBeUndefined();
  });

  it("leaves a web order's receipt with its sale date and no reprint line", () => {
    const soldAt = new Date(2026, 9, 5, 14, 30).toISOString();
    const doc = buildReceiptDoc({ ...base, soldAt, reprintedAt: getReprintedAt({ items: [webLine] }) });
    expect(doc.metaRows?.[0].value).toBe(formatDateOnly(soldAt));
    expect(doc.footerLines).toEqual([DEFAULT_RECEIPT_LABELS.thankYou]);
  });
});
