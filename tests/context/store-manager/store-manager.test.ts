import { beforeEach, describe, expect, it, vi } from "vitest";
import { useStoreManager } from "@/context/store-manager";

const steps = vi.hoisted(() => [] as string[]);

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async (command: string) => void steps.push(command)) }));
vi.mock("@/utils/storage", () => ({ default: { setItem: vi.fn(async () => {}), removeItem: vi.fn(async () => {}) } }));
vi.mock("@/utils/reset", () => ({ resetOnBackendChange: vi.fn(async () => void steps.push("reset")) }));
vi.mock("@/config/medusa", () => ({ initializeSdk: vi.fn(async () => void steps.push("initializeSdk")) }));

const a = { id: "a", name: "A", backendUrl: "https://a.example.com" };
const b = { id: "b", name: "B", backendUrl: "https://b.example.com" };
const given = (stores: typeof a[]) => useStoreManager.setState({ stores, activeStoreId: "a", activeStore: a });

beforeEach(() => void steps.splice(0));

describe("deleting a store", () => {
  it("drops the old server before connecting to the next one", async () => {
    given([a, b]);
    await useStoreManager.getState().deleteStore("a");
    expect(steps).toEqual(["delete_store_url", "set_active_backend", "reset", "initializeSdk"]);
    expect(useStoreManager.getState().activeStore).toEqual(b);
  });

  it("drops the old server when no store is left", async () => {
    given([a]);
    await useStoreManager.getState().deleteStore("a");
    expect(steps).toEqual(["delete_store_url", "clear_active_backend", "reset"]);
  });

  it("leaves the connection alone when another store is deleted", async () => {
    given([a, b]);
    await useStoreManager.getState().deleteStore("b");
    expect(steps).toEqual(["delete_store_url"]);
  });
});
