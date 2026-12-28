import { logger, safeStringify } from "@/utils/logger";
import { Store } from "@tauri-apps/plugin-store";

type NumberKeys = "last_login";

export type StringKeys = "draft_order_id" | "sales_channel_id" | "stock_location_id" | "active_store_id" | "whats_new_seen";

type BooleanKeys = "sound_enabled" | "store_setup_dismissed";

export type StoreThemeCache = {
  primaryColor?: string;
  secondaryColor?: string;
  fontScale?: string;
  brandName?: string;
};

type ObjectKeys =
  | "printers"
  | "cart"
  | "orders_filters"
  | "parked_filters"
  | "store_theme"
  | "stores"
  | "user_preferences"
  | "date_time_preferences"
  | "register_session"
  | "closed_register_sessions"
  | "last_admin";

type Keys = StringKeys | NumberKeys | BooleanKeys | ObjectKeys;

function getItem(key: NumberKeys): Promise<number | undefined>;
function getItem(key: StringKeys): Promise<string | undefined>;
function getItem(key: BooleanKeys): Promise<boolean | undefined>;
function getItem<T>(key: ObjectKeys): Promise<T | undefined>;

async function getItem<D>(key: Keys): Promise<D | undefined> {
  try {
    const store = await Store.load("pos-storage.json");
    const value = await store.get<D>(key);
    return value || undefined;
  } catch (error) {
    void logger.error(`Failed to get item "${key}" from storage: ${safeStringify(error)}`);
    return undefined;
  }
}

// `getItem` reports a failed read as `undefined`, which is indistinguishable from
// "never set". Callers that would overwrite on a miss must use this instead.
async function getItemOrThrow<D>(key: ObjectKeys): Promise<D | undefined> {
  const store = await Store.load("pos-storage.json");
  return (await store.get<D>(key)) ?? undefined;
}

function setItem(key: NumberKeys, value: number): Promise<void>;
function setItem(key: StringKeys, value: string): Promise<void>;
function setItem(key: BooleanKeys, value: boolean): Promise<void>;
function setItem<T>(key: ObjectKeys, value: T): Promise<void>;

async function setItem<D>(key: Keys, value: D): Promise<void> {
  try {
    const store = await Store.load("pos-storage.json");
    await store.set(key, value);
    await store.save();
  } catch (error) {
    void logger.error(`Failed to set item "${key}" in storage: ${safeStringify(error)}`);
  }
}

async function removeItem(key: Keys): Promise<void> {
  try {
    const store = await Store.load("pos-storage.json");
    await store.delete(key);
    await store.save();
  } catch (error) {
    void logger.error(`Failed to remove item "${key}" from storage: ${safeStringify(error)}`);
  }
}

async function clear(): Promise<void> {
  try {
    const store = await Store.load("pos-storage.json");

    // Preserve terminal-scoped keys on logout (register sessions belong to the
    // drawer, not the user — a shift must survive a cashier switch).
    const objectKeysToPreserve: ObjectKeys[] = [
      "printers",
      "cart",
      "store_theme",
      "stores",
      "user_preferences",
      "register_session",
      "closed_register_sessions",
    ];
    const stringKeysToPreserve: StringKeys[] = [
      "draft_order_id",
      "sales_channel_id",
      "stock_location_id",
      "active_store_id",
      "whats_new_seen",
    ];
    const allKeysToPreserve = [
      ...objectKeysToPreserve,
      ...stringKeysToPreserve,
    ];
    const preservedData: Record<string, unknown> = {};

    // Save the values we want to preserve
    for (const key of allKeysToPreserve) {
      const value = await store.get(key);
      if (value !== null && value !== undefined) {
        preservedData[key] = value;
      }
    }

    // Clear all data
    await store.clear();

    // Restore preserved data
    for (const [key, value] of Object.entries(preservedData)) {
      await store.set(key, value);
    }

    await store.save();
  } catch (error) {
    void logger.error(`Failed to clear storage: ${safeStringify(error)}`);
  }
}

async function clearOnBackendChange(): Promise<void> {
  try {
    const store = await Store.load("pos-storage.json");

    const objectKeysToPreserve: ObjectKeys[] = ["printers", "stores", "user_preferences"];
    const stringKeysToPreserve: StringKeys[] = ["active_store_id", "whats_new_seen"];
    const booleanKeysToPreserve: BooleanKeys[] = ["sound_enabled"];
    const allKeysToPreserve = [
      ...objectKeysToPreserve,
      ...stringKeysToPreserve,
      ...booleanKeysToPreserve,
    ];
    const preservedData: Record<string, unknown> = {};

    // Save the values we want to preserve
    for (const key of allKeysToPreserve) {
      const value = await store.get(key);
      if (value !== null && value !== undefined) {
        preservedData[key] = value;
      }
    }

    // Clear all data
    await store.clear();

    // Restore preserved data
    for (const [key, value] of Object.entries(preservedData)) {
      await store.set(key, value);
    }

    await store.save();
  } catch (error) {
    void logger.error(`Failed to clear storage on backend change: ${safeStringify(error)}`);
  }
}

// The updater restarts the process without the store plugin's exit-save running,
// so anything still inside the auto-save debounce has to be forced out first.
async function flush(): Promise<void> {
  await Promise.all(
    ["pos-storage.json", ".auth.dat"].map(async (path) => {
      try {
        const store = await Store.load(path);
        await store.save();
      } catch (error) {
        void logger.error(`Failed to flush "${path}": ${safeStringify(error)}`);
      }
    })
  );
}

export default {
  getItem,
  getItemOrThrow,
  setItem,
  removeItem,
  clear,
  clearOnBackendChange,
  flush,
};
