import { beforeEach, describe, expect, it, vi } from "vitest";
import { useStoreManager } from "@/context/store-manager";

const steps = vi.hoisted(() => [] as string[]);
const till = vi.hoisted(() => ({ lastServer: "", stored: {} as Record<string, unknown>, unreadable: false }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    if (command === "load_config") return { backend_url: till.lastServer };
    steps.push(command);
  }),
}));
vi.mock("@/utils/storage", () => ({
  default: {
    setItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
    getItem: vi.fn(async (key: string) => (till.unreadable ? undefined : till.stored[key])),
    getItemOrThrow: vi.fn(async (key: string) => {
      if (till.unreadable) throw new Error("unreadable");
      return till.stored[key];
    }),
  },
}));
vi.mock("@/utils/reset", () => ({ resetOnBackendChange: vi.fn(async () => void steps.push("reset")) }));
vi.mock("@/config/medusa", () => ({ initializeSdk: vi.fn(async () => void steps.push("initializeSdk")) }));

const a = { id: "a", name: "A", backendUrl: "https://a.example.com" };
const b = { id: "b", name: "B", backendUrl: "https://b.example.com" };
const given = (stores: typeof a[]) => useStoreManager.setState({ stores, activeStoreId: "a", activeStore: a });

beforeEach(() => {
  steps.splice(0);
  Object.assign(till, { lastServer: a.backendUrl, stored: {}, unreadable: false });
});

describe("deleting a store", () => {
  it("drops the old server before connecting to the next one", async () => {
    given([a, b]);
    await useStoreManager.getState().deleteStore("a", async () => true);
    expect(steps).toEqual(["delete_store_url", "set_active_backend", "reset", "initializeSdk"]);
    expect(useStoreManager.getState().activeStore).toEqual(b);
  });

  it("drops the old server when no store is left", async () => {
    given([a]);
    await useStoreManager.getState().deleteStore("a", async () => true);
    expect(steps).toEqual(["delete_store_url", "clear_active_backend", "reset"]);
  });

  it("leaves the connection alone when another store is deleted", async () => {
    given([a, b]);
    await useStoreManager.getState().deleteStore("b", async () => true);
    expect(steps).toEqual(["delete_store_url"]);
  });
});

describe("choosing a store when none is active, as after Switch store on the slow-start screen", () => {
  const noneActive = () => useStoreManager.setState({ stores: [a, b], activeStoreId: null, activeStore: null });
  const never = vi.fn(async () => false);

  it("keeps everything when it is the same server again", async () => {
    noneActive();
    till.stored = { register_session: { status: "open" } };
    await useStoreManager.getState().setActiveStore("a", never);
    expect(steps).not.toContain("reset");
    expect(steps).toContain("initializeSdk");
    expect(never).not.toHaveBeenCalled();
    expect(useStoreManager.getState().activeStore).toEqual(a);
  });

  it("keeps everything when the same server is added again", async () => {
    noneActive();
    await useStoreManager.getState().addStore({ backendUrl: a.backendUrl }, never);
    expect(steps).not.toContain("reset");
  });

  it("starts clean on another server", async () => {
    noneActive();
    await useStoreManager.getState().setActiveStore("b", never);
    expect(steps).toEqual(["set_active_backend", "reset", "initializeSdk"]);
  });
});

describe("moving to another server with shift data on the till", () => {
  const OPEN = { register_session: { status: "open" } };
  const Z_REPORTS = { closed_register_sessions: [{ id: "s_1" }] };
  const store = () => useStoreManager.getState();
  type Ask = () => Promise<boolean>;
  const moves: [string, (ask: Ask) => Promise<boolean>][] = [
    ["selecting a store", (ask) => store().setActiveStore("b", ask)],
    ["adding a store", (ask) => store().addStore({ backendUrl: "https://c.example.com" }, ask)],
    ["changing the store's address", (ask) => store().updateStore("a", { backendUrl: "https://c.example.com" }, ask)],
    ["deleting the store", (ask) => store().deleteStore("a", ask)],
  ];

  it.each(moves)("changes nothing when %s is not confirmed", async (_name, move) => {
    given([a, b]);
    till.stored = OPEN;
    const ask = vi.fn(async () => false);
    await move(ask);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(steps).toEqual([]);
    expect(store()).toMatchObject({ stores: [a, b], activeStoreId: "a", activeStore: a });
  });

  it.each(moves)("goes ahead when %s is confirmed", async (_name, move) => {
    given([a, b]);
    till.stored = OPEN;
    const ask = vi.fn(async () => true);
    await move(ask);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(steps).toContain("reset");
  });

  it.each([
    ["stored Z reports", () => (till.stored = Z_REPORTS)],
    ["a cart with items, even with no shift open", () => (till.stored = { cart: { items: [{ variant_id: "wine" }] } })],
    ["shift data that cannot be read", () => (till.unreadable = true)],
  ])("asks for %s too", async (_name, arrange) => {
    given([a, b]);
    arrange();
    const ask = vi.fn(async () => false);
    await store().setActiveStore("b", ask);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(steps).toEqual([]);
  });

  it("does not ask when there is nothing to lose", async () => {
    given([a, b]);
    till.stored = { closed_register_sessions: [], cart: { items: [] } };
    const ask = vi.fn(async () => false);
    await store().setActiveStore("b", ask);
    expect(ask).not.toHaveBeenCalled();
    expect(steps).toEqual(["set_active_backend", "reset", "initializeSdk"]);
  });
});
