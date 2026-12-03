import { beforeEach, describe, expect, it, vi } from "vitest";
import { archiveClosedSession, HISTORY_LIMIT } from "@/utils/pos/register/history";
import type { RegisterSession } from "@/types/register";

const disk = vi.hoisted(() => ({ data: new Map<string, unknown>(), failReads: 0 }));

vi.mock("@tauri-apps/plugin-store", () => ({
  Store: {
    load: async () => ({
      get: async (key: string) => {
        if (disk.failReads > 0) {
          disk.failReads -= 1;
          throw new Error("read failed");
        }
        return disk.data.get(key);
      },
      set: async (key: string, value: unknown) => void disk.data.set(key, value),
      save: async () => {},
    }),
  },
}));
vi.mock("@/utils/logger", () => ({ logger: { error: vi.fn() }, safeStringify: String }));

const shift = (id: string): RegisterSession => ({
  id,
  status: "closed",
  openedAt: "2026-12-01T08:00:00Z",
  openingFloat: 100,
  movements: [],
});
const savedIds = () => (disk.data.get("closed_register_sessions") as RegisterSession[] | undefined)?.map((s) => s.id);

beforeEach(() => {
  disk.data.clear();
  disk.failReads = 0;
});

describe("archiveClosedSession", () => {
  it("puts the newest shift first and keeps a limited number", async () => {
    disk.data.set("closed_register_sessions", Array.from({ length: HISTORY_LIMIT }, (_, i) => shift(`old_${i}`)));
    await archiveClosedSession(shift("new"));
    expect(savedIds()).toHaveLength(HISTORY_LIMIT);
    expect(savedIds()?.slice(0, 2)).toEqual(["new", "old_0"]);
  });

  it("starts the history on a till that has none", async () => {
    await archiveClosedSession(shift("first"));
    expect(savedIds()).toEqual(["first"]);
  });

  it("keeps every earlier shift when the history cannot be read, and lets the close go on", async () => {
    disk.data.set("closed_register_sessions", [shift("b"), shift("a")]);
    disk.failReads = 2;
    await archiveClosedSession(shift("new"));
    expect(savedIds()).toEqual(["b", "a"]);
  });

  it("adds the shift when only the first read fails", async () => {
    disk.data.set("closed_register_sessions", [shift("a")]);
    disk.failReads = 1;
    await archiveClosedSession(shift("new"));
    expect(savedIds()).toEqual(["new", "a"]);
  });
});
