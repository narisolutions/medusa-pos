import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryObserver } from "@tanstack/react-query";
import type { AdminOrder } from "@medusajs/types";
import { useRefund } from "@/components/order/refund-dialog/hooks";
import { queryClient, queryKeys } from "@/config/query";
import { runHook } from "../../../run-hook";

type Refund = { id: string; amount: number };
type Payment = { id: string; provider_id: string; amount: number; captured_at: string; refunds: Refund[] };

const timeout = () => Object.assign(new Error("Request timed out after 15s"), { name: "TimeoutError" });

const server = vi.hoisted(() => ({ payments: [] as Payment[], readsFail: false, nextId: 0 }));
const till = vi.hoisted(() => ({
  refund: vi.fn(),
  recordCash: vi.fn(async () => {}),
  openDrawer: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: till.toast }));
vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => queryClient,
}));
// The real form ignores what is typed until it is on a page.
vi.mock("react-hook-form", () => ({
  useForm: ({ defaultValues }: { defaultValues: Record<string, unknown> }) => {
    const values = { ...defaultValues };
    return {
      getValues: () => values,
      setValue: (name: string, value: unknown) => void (values[name] = value),
      clearErrors: () => {},
      setError: () => {},
      reset: () => {},
      handleSubmit: () => () => {},
    };
  },
}));
vi.mock("@/utils/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  safeStringify: String,
}));
vi.mock("@/config/medusa", () => ({
  getSdk: () => ({
    admin: {
      payment: {
        refund: till.refund,
        retrieve: async (id: string) => {
          if (server.readsFail) throw timeout();
          return { payment: structuredClone(server.payments.find((p) => p.id === id)) };
        },
      },
      order: {
        retrieve: async () => {
          if (server.readsFail) throw timeout();
          return { order: orderNow() };
        },
      },
    },
  }),
}));
vi.mock("@/hooks/queries/useQueryStore", () => ({
  useQueryStore: () => ({
    data: {
      metadata: {
        pos: {
          payment_methods: [
            { id: "pp_cash_pos", label: "Cash", type: "cash", enabled: true },
            { id: "pp_card_pos", label: "Card", type: "card", enabled: true },
          ],
        },
      },
    },
  }),
}));
vi.mock("@/hooks/queries/useQueryRefundReasons", () => ({ useQueryRefundReasons: () => ({ data: [] }) }));
vi.mock("@/hooks/order/usePostSaleCash", () => ({
  usePostSaleCash: () => ({ record: till.recordCash, openDrawer: till.openDrawer, isCashBlocked: false }),
}));

const orderNow = () =>
  structuredClone({
    id: "order_1",
    display_id: 12,
    currency_code: "gel",
    payment_collections: [{ id: "pc_1", payments: server.payments }],
  }) as unknown as AdminOrder;

const paid = (id: string, amount: number, refunds: Refund[] = []): Payment => ({
  id,
  provider_id: "pp_cash_pos",
  amount,
  captured_at: "2026-12-24T09:00:00Z",
  refunds,
});
const refundOnServer = (id: string, amount: number) =>
  server.payments.find((p) => p.id === id)!.refunds.push({ id: `ref_${++server.nextId}`, amount });
const refunded = () => server.payments.flatMap((p) => p.refunds).map((r) => r.amount);

const onClose = vi.fn();
const onRefunded = vi.fn();
/** The dialog as a return opens it, locked to what the customer is owed. */
const dialog = (owed: number) => {
  const order = orderNow();
  return runHook(() => useRefund(order, true, onClose, owed, onRefunded));
};

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(server, { payments: [paid("pay_1", 100)], readsFail: false, nextId: 0 });
  till.refund.mockReset().mockImplementation(async (id: string, body: { amount: number }) => {
    refundOnServer(id, body.amount);
    return {};
  });
});

const loseReply = (whenDone: () => void = () => {}) =>
  till.refund.mockImplementationOnce(async (id: string, body: { amount: number }) => {
    refundOnServer(id, body.amount);
    whenDone();
    throw timeout();
  });

const expectFinishedOnce = (amount: number) => {
  expect(till.recordCash).toHaveBeenCalledExactlyOnceWith(expect.anything(), "drop", amount, expect.any(String));
  expect(onRefunded).toHaveBeenCalledExactlyOnceWith(amount, "Cash");
  expect(till.toast.success).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
};

it("opens with the whole amount filled in, for the first key to type over", () => {
  const { amountText, isAmountPrefilled } = runHook(() => useRefund(orderNow(), true, onClose));
  expect({ amountText, isAmountPrefilled }).toEqual({ amountText: "100", isAmountPrefilled: true });
});

it("refunds once and logs the cash", async () => {
  await dialog(30).handleConfirm();
  expect(refunded()).toEqual([30]);
  expectFinishedOnce(30);
});

describe("a refund whose answer from the server is lost", () => {
  it("is finished as usual when the server made it", async () => {
    loseReply();
    await dialog(30).handleConfirm();
    expect(refunded()).toEqual([30]);
    expectFinishedOnce(30);
    expect(till.toast.error).not.toHaveBeenCalled();
  });

  it("is finished as usual when the server made it but answered with an error", async () => {
    till.refund.mockImplementationOnce(async (id: string, body: { amount: number }) => {
      refundOnServer(id, body.amount);
      throw Object.assign(new Error("HTTP 502"), { status: 502 });
    });
    await dialog(30).handleConfirm();
    expect(refunded()).toEqual([30]);
    expectFinishedOnce(30);
  });

  it("can be sent again when the server did not make it", async () => {
    till.refund.mockRejectedValueOnce(timeout());
    const { handleConfirm } = dialog(30);
    await handleConfirm();
    expect(till.toast.error).toHaveBeenCalledTimes(1);
    expect(till.recordCash).not.toHaveBeenCalled();

    await handleConfirm();
    expect(refunded()).toEqual([30]);
    expectFinishedOnce(30);
  });

  it("is not sent again until the server can say whether it was made", async () => {
    loseReply(() => (server.readsFail = true));
    const { handleConfirm } = dialog(30);
    await handleConfirm();
    await handleConfirm();
    expect(refunded()).toEqual([30]);
    expect(till.toast.success).not.toHaveBeenCalled();

    server.readsFail = false;
    await handleConfirm();
    expect(refunded()).toEqual([30]);
    expectFinishedOnce(30);
  });

  it("is not mistaken for an earlier refund of the same amount", async () => {
    server.payments = [paid("pay_1", 100, [{ id: "ref_old", amount: 30 }])];
    till.refund.mockRejectedValueOnce(timeout());
    await dialog(30).handleConfirm();
    expect(till.toast.error).toHaveBeenCalledTimes(1);
    expect(till.toast.success).not.toHaveBeenCalled();
    expect(till.recordCash).not.toHaveBeenCalled();
  });

  it("is finished as usual when it was the second part of a split refund", async () => {
    server.payments = [paid("pay_1", 100), paid("pay_2", 50)];
    till.refund.mockImplementationOnce(async (id: string, body: { amount: number }) => void refundOnServer(id, body.amount));
    loseReply();
    await dialog(120).handleConfirm();
    expect(refunded()).toEqual([100, 20]);
    expectFinishedOnce(120);
    expect(till.toast.error).not.toHaveBeenCalled();
  });
});

describe("a split refund whose second part can't be checked", () => {
  it("logs the first part at once and the second when it is confirmed", async () => {
    server.payments = [paid("pay_1", 100), paid("pay_2", 50)];
    till.refund.mockImplementationOnce(async (id: string, body: { amount: number }) => void refundOnServer(id, body.amount));
    loseReply(() => (server.readsFail = true));
    const { handleConfirm } = dialog(120);
    await handleConfirm();
    expect(till.recordCash.mock.calls.map((call: unknown[]) => call[2])).toEqual([100]);
    expect(onClose).not.toHaveBeenCalled();

    server.readsFail = false;
    await handleConfirm();
    expect(refunded()).toEqual([100, 20]);
    expect(till.recordCash.mock.calls.map((call: unknown[]) => call[2])).toEqual([100, 20]);
    expect(onRefunded).toHaveBeenCalledExactlyOnceWith(120, "Cash");
  });
});

describe("an unconfirmed refund whose choices were changed since", () => {
  /** Not locked to an amount owed, so the cashier types it. */
  const openDialog = (amount: number) => {
    const order = orderNow();
    const hook = runHook(() => useRefund(order, true, onClose, undefined, onRefunded));
    hook.setAmount(String(amount));
    return hook;
  };
  const expectOnlyReported = (amount: number) => {
    expect(till.toast.success).not.toHaveBeenCalled();
    expect(till.toast.warning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(String(amount)));
    expect(onClose).toHaveBeenCalled();
  };

  it("is reported when it was made, and the new amount is not sent on top", async () => {
    loseReply(() => (server.readsFail = true));
    const { handleConfirm, setAmount } = openDialog(30);
    await handleConfirm();
    server.readsFail = false;
    setAmount("20");
    await handleConfirm();

    expect(refunded()).toEqual([30]);
    expect(till.recordCash).toHaveBeenCalledExactlyOnceWith(expect.anything(), "drop", 30, expect.any(String));
    expectOnlyReported(30);
  });

  it("is on the order page by the time the cashier is told to check the order", async () => {
    let onPage: number[] = [];
    const page = new QueryObserver<number[]>(queryClient, {
      queryKey: queryKeys.orders.detail("order_1"),
      queryFn: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return refunded();
      },
    });
    const leavePage = page.subscribe(({ data }) => void (onPage = data ?? []));
    await page.refetch();

    loseReply(() => (server.readsFail = true));
    const { handleConfirm, setAmount } = openDialog(30);
    await handleConfirm();
    server.readsFail = false;
    setAmount("20");
    let whenTold: number[] | undefined;
    till.toast.warning.mockImplementationOnce(() => void (whenTold = onPage));
    await handleConfirm();
    leavePage();
    queryClient.clear();

    expect(whenTold).toEqual([30]);
    expectOnlyReported(30);
  });

  it("is forgotten when it was not made: only the new amount is sent", async () => {
    till.refund.mockImplementationOnce(async () => {
      server.readsFail = true;
      throw timeout();
    });
    const { handleConfirm, setAmount } = openDialog(30);
    await handleConfirm();
    server.readsFail = false;
    setAmount("20");
    await handleConfirm();

    expect(refunded()).toEqual([20]);
    expect(till.toast.success).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the dialog was closed", (hook: ReturnType<typeof dialog>) => hook.handleClose()],
    ["another payment was chosen", (hook: ReturnType<typeof dialog>) => hook.handleSelectPayment("pay_2")],
  ])("never sends the rest of an old split refund once %s", async (_name, change) => {
    server.payments = [paid("pay_1", 100), paid("pay_2", 50)];
    till.refund.mockImplementationOnce(async (id: string, body: { amount: number }) => void refundOnServer(id, body.amount));
    till.refund.mockImplementationOnce(async () => {
      server.readsFail = true;
      throw timeout();
    });
    const hook = dialog(120);
    await hook.handleConfirm();
    server.readsFail = false;
    change(hook);
    await hook.handleConfirm();

    expect(refunded()).toEqual([100]);
    expect(till.refund).toHaveBeenCalledTimes(2);
    expect(onRefunded).not.toHaveBeenCalled();
    expectOnlyReported(100);
  });
});

it("does not send a second refund when a slow server makes the first one late", async () => {
  till.refund.mockRejectedValueOnce(timeout());
  const { handleConfirm } = dialog(30);
  await handleConfirm();
  refundOnServer("pay_1", 30);

  await handleConfirm();
  expect(refunded()).toEqual([30]);
  expectFinishedOnce(30);
});

describe("cash that could not be logged in the register", () => {
  beforeEach(() => {
    till.recordCash.mockRejectedValueOnce(new Error("disk full"));
  });

  it("does not make a finished refund look failed, and says what to log by hand", async () => {
    await dialog(30).handleConfirm();
    expect(refunded()).toEqual([30]);
    expect(till.toast.success).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(till.toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/30.*not logged/));
  });

  it("is logged with the rest when the refund is confirmed", async () => {
    server.payments = [paid("pay_1", 100), paid("pay_2", 50)];
    till.refund.mockImplementationOnce(async (id: string, body: { amount: number }) => void refundOnServer(id, body.amount));
    loseReply(() => (server.readsFail = true));
    const { handleConfirm } = dialog(120);
    await handleConfirm();
    server.readsFail = false;
    await handleConfirm();

    expect(refunded()).toEqual([100, 20]);
    expect(till.recordCash.mock.calls.map((call: unknown[]) => call[2])).toEqual([100, 120]);
    expect(till.toast.success).toHaveBeenCalledTimes(1);
  });
});

it("sends nothing when the order can't be read first", async () => {
  server.readsFail = true;
  await dialog(30).handleConfirm();
  expect(till.refund).not.toHaveBeenCalled();
  expect(till.toast.error).toHaveBeenCalledTimes(1);
});

it("shows the reason when a refund is refused", async () => {
  till.refund.mockRejectedValue(Object.assign(new Error("HTTP 400"), { status: 400, body: { message: "More than was paid" } }));
  await dialog(30).handleConfirm();
  expect(till.toast.error).toHaveBeenCalledExactlyOnceWith("More than was paid");
  expect(till.recordCash).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});
