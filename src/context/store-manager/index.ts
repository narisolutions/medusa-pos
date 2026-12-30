import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { CartItem, StoreConfig } from "@/types/utils";
import storage from "@/utils/storage";
import { resetOnBackendChange } from "@/utils/reset";
import type { RegisterSession } from "@/types/register";

type StoredStore = { id: string; name: string; logo?: string };

/** Asks the cashier whether this till's shift data and cart may be deleted. */
type ConfirmDataLoss = () => Promise<boolean>;

interface StoreManagerState {
  stores: StoreConfig[];
  activeStoreId: string | null;
  isHydrated: boolean;
  activeStore: StoreConfig | null;
  loadStores: () => Promise<void>;
  // These four resolve false when the cashier declined and nothing was changed.
  addStore: (data: { backendUrl: string }, confirmLoss: ConfirmDataLoss) => Promise<boolean>;
  updateStore: (id: string, data: { backendUrl: string }, confirmLoss: ConfirmDataLoss) => Promise<boolean>;
  deleteStore: (id: string, confirmLoss: ConfirmDataLoss) => Promise<boolean>;
  setActiveStore: (id: string, confirmLoss: ConfirmDataLoss) => Promise<boolean>;
  updateActiveLogo: (logo: string | undefined) => Promise<void>;
  updateActiveName: (name: string) => Promise<void>;
}

/** The server the data on this till belongs to, also when no store is active ("Switch store" at boot). */
async function currentServer(activeStore: StoreConfig | null): Promise<string | undefined> {
  if (activeStore) return activeStore.backendUrl;
  return invoke<{ backend_url: string }>("load_config").then(
    (config) => config.backend_url,
    () => undefined
  );
}

/** An open register, stored Z reports or a cart with items: all deleted with the old server. */
async function hasDataToLose(): Promise<boolean> {
  try {
    const open = await storage.getItemOrThrow<RegisterSession>("register_session");
    const closed = await storage.getItemOrThrow<RegisterSession[]>("closed_register_sessions");
    const cart = await storage.getItemOrThrow<{ items?: CartItem[] }>("cart");
    return open?.status === "open" || !!closed?.length || !!cart?.items?.length;
  } catch {
    // Unreadable is not the same as empty.
    return true;
  }
}

const mayReset = async (confirmLoss: ConfirmDataLoss): Promise<boolean> =>
  !(await hasDataToLose()) || (await confirmLoss());

function createStoreManagerStore() {
  return create<StoreManagerState>((set, get) => ({
    stores: [],
    activeStoreId: null,
    isHydrated: false,
    activeStore: null,

    loadStores: async () => {
      type RawStore = StoredStore & { backendUrl?: string };
      const raw = (await storage.getItem<RawStore[]>("stores")) ?? [];
      const activeStoreId = (await storage.getItem("active_store_id")) ?? null;

      // One-time migration: if stores in storage still have backendUrl, move them to config file
      if (raw.some((s) => s.backendUrl)) {
        for (const s of raw) {
          if (s.backendUrl) {
            await invoke("save_store_url", { storeId: s.id, backendUrl: s.backendUrl });
          }
        }
        const rawActive = raw.find((s) => s.id === activeStoreId);
        if (rawActive) {
          await invoke("set_active_backend", { storeId: rawActive.id });
        }
        await storage.setItem<StoredStore[]>(
          "stores",
          raw.map((s) => ({ id: s.id, name: s.name, logo: s.logo })),
        );
      }

      const storeUrls = await invoke<Record<string, string>>("load_store_urls").catch(
        () => ({}) as Record<string, string>,
      );

      const stores: StoreConfig[] = raw.map((s) => ({
        id: s.id,
        name: s.name,
        logo: s.logo,
        backendUrl: storeUrls[s.id] ?? "",
      }));

      const activeStore = stores.find((s) => s.id === activeStoreId) ?? null;
      set({ stores, activeStoreId, activeStore, isHydrated: true });

      if (activeStore) {
        const { initializeSdk } = await import("@/config/medusa");
        await initializeSdk(activeStore.backendUrl);
      }
    },

    addStore: async (data, confirmLoss) => {
      const serverChanged = (await currentServer(get().activeStore)) !== data.backendUrl;
      if (serverChanged && !(await mayReset(confirmLoss))) return false;

      const id = crypto.randomUUID();
      const storedStores: StoredStore[] = [
        ...get().stores.map((s) => ({ id: s.id, name: s.name, logo: s.logo })),
        { id, name: data.backendUrl },
      ];

      await invoke("save_store_url", { storeId: id, backendUrl: data.backendUrl });
      await invoke("set_active_backend", { storeId: id });
      await storage.setItem<StoredStore[]>("stores", storedStores);
      await storage.setItem("active_store_id", id);

      const newStore: StoreConfig = { id, name: data.backendUrl, backendUrl: data.backendUrl };
      set({ stores: [...get().stores, newStore], activeStoreId: id, activeStore: newStore });

      if (serverChanged) await resetOnBackendChange();
      const { initializeSdk } = await import("@/config/medusa");
      await initializeSdk();
      return true;
    },

    updateStore: async (id, data, confirmLoss) => {
      const existing = get().stores.find((s) => s.id === id);
      const urlChanged = existing?.backendUrl !== data.backendUrl;
      const updated: StoreConfig = {
        ...(existing ?? { id, logo: undefined }),
        // Reset name to backendUrl when URL changes (new backend = new store name)
        name: urlChanged ? data.backendUrl : (existing?.name ?? data.backendUrl),
        backendUrl: data.backendUrl,
      };
      const stores = get().stores.map((s) => (s.id === id ? updated : s));

      const isActive = get().activeStoreId === id;
      if (isActive && urlChanged && !(await mayReset(confirmLoss))) return false;

      await invoke("save_store_url", { storeId: id, backendUrl: data.backendUrl });

      if (isActive && urlChanged) {
        await invoke("set_active_backend", { storeId: id });
        await resetOnBackendChange();
        const { initializeSdk } = await import("@/config/medusa");
        await initializeSdk();
      }

      await storage.setItem<StoredStore[]>(
        "stores",
        stores.map((s) => ({ id: s.id, name: s.name, logo: s.logo })),
      );

      const activeStore = isActive ? updated : get().activeStore;
      set({ stores, activeStore });
      return true;
    },

    deleteStore: async (id, confirmLoss) => {
      const stores = get().stores.filter((s) => s.id !== id);
      const wasActive = get().activeStoreId === id;
      const next = stores[0] ?? null;
      const serverChanged = wasActive && next?.backendUrl !== get().activeStore?.backendUrl;
      if (serverChanged && !(await mayReset(confirmLoss))) return false;

      await invoke("delete_store_url", { storeId: id });
      await storage.setItem<StoredStore[]>(
        "stores",
        stores.map((s) => ({ id: s.id, name: s.name, logo: s.logo })),
      );

      if (wasActive) {
        const nextId = next?.id ?? null;

        if (next && nextId) {
          await storage.setItem("active_store_id", nextId);
          await invoke("set_active_backend", { storeId: nextId });
          // Without this the app keeps talking to the deleted store's server.
          if (serverChanged) await resetOnBackendChange();
          const { initializeSdk } = await import("@/config/medusa");
          await initializeSdk();
        } else {
          await storage.removeItem("active_store_id");
          await invoke("clear_active_backend");
          await resetOnBackendChange();
        }

        set({ stores, activeStoreId: nextId, activeStore: next });
      } else {
        set({ stores });
      }
      return true;
    },

    updateActiveName: async (name) => {
      const { activeStoreId, activeStore, stores } = get();
      if (!activeStore || !activeStoreId) return;

      const updated: StoreConfig = { ...activeStore, name };
      const updatedStores = stores.map((s) => (s.id === activeStoreId ? updated : s));

      await storage.setItem<StoredStore[]>(
        "stores",
        updatedStores.map((s) => ({ id: s.id, name: s.name, logo: s.logo })),
      );

      set({ activeStore: updated, stores: updatedStores });
    },

    updateActiveLogo: async (logo) => {
      const { activeStoreId, activeStore, stores } = get();
      if (!activeStore || !activeStoreId) return;

      const updated: StoreConfig = { ...activeStore, logo };
      const updatedStores = stores.map((s) => (s.id === activeStoreId ? updated : s));

      await storage.setItem<StoredStore[]>(
        "stores",
        updatedStores.map((s) => ({ id: s.id, name: s.name, logo: s.logo })),
      );

      set({ activeStore: updated, stores: updatedStores });
    },

    setActiveStore: async (id, confirmLoss) => {
      const store = get().stores.find((s) => s.id === id);
      if (!store) return false;

      if ((await currentServer(get().activeStore)) !== store.backendUrl) {
        if (!(await mayReset(confirmLoss))) return false;
        await invoke("set_active_backend", { storeId: id });
        await resetOnBackendChange();
      }
      // Also for the same server: after "Switch store" at boot nothing has connected yet.
      const { initializeSdk } = await import("@/config/medusa");
      await initializeSdk();

      await storage.setItem("active_store_id", id);
      set({ activeStoreId: id, activeStore: store });
      return true;
    },
  }));
}

// In dev, preserve the store instance across HMR re-evaluations of this module.
let useStoreManager: ReturnType<typeof createStoreManagerStore>;

if (import.meta.env.DEV && import.meta.hot) {
  if (!import.meta.hot.data.store) {
    import.meta.hot.data.store = createStoreManagerStore();
  }
  useStoreManager = import.meta.hot.data.store as ReturnType<typeof createStoreManagerStore>;
  import.meta.hot.accept();
} else {
  useStoreManager = createStoreManagerStore();
}

export { useStoreManager };
