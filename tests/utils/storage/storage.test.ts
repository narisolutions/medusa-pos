import { beforeEach, expect, it, vi } from "vitest";
import storage from "@/utils/storage";

const disk = vi.hoisted(() => new Map<string, unknown>());

vi.mock("@tauri-apps/plugin-store", () => ({
  Store: {
    load: async () => ({
      get: async (key: string) => disk.get(key),
      set: async (key: string, value: unknown) => void disk.set(key, value),
      delete: async (key: string) => disk.delete(key),
      clear: async () => disk.clear(),
      save: async () => {},
    }),
  },
}));

beforeEach(async () => {
  disk.clear();
  await storage.setItem("whats_new_seen", "0.11.0");
  await storage.setItem("last_login", 1);
});

it.each([
  ["a logout", () => storage.clear()],
  ["a server change", () => storage.clearOnBackendChange()],
])("remembers which news this till has seen after %s", async (_name, clear) => {
  await clear();
  expect(await storage.getItem("whats_new_seen")).toBe("0.11.0");
  expect(await storage.getItem("last_login")).toBeUndefined();
});
