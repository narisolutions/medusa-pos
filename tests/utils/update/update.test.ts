import { describe, it, expect, vi } from "vitest";
import { canInstallUpdateNow, installUpdate } from "@/utils/update";

describe("canInstallUpdateNow", () => {
  it("allows installing at an empty till", () => {
    expect(canInstallUpdateNow({ itemCount: 0, draftOrderId: null })).toBe(true);
  });

  it("waits while a sale is rung up or being paid", () => {
    expect(canInstallUpdateNow({ itemCount: 2, draftOrderId: null })).toBe(false);
  });

  it("waits while the till is bound to a parked draft", () => {
    expect(canInstallUpdateNow({ itemCount: 0, draftOrderId: "draft_1" })).toBe(false);
  });
});

describe("installUpdate", () => {
  const setUp = () => {
    const steps: string[] = [];
    const step = (name: string) => vi.fn(async () => void steps.push(name));
    const update = { download: step("download"), install: step("install") };
    const deps = { canInstall: vi.fn(() => true), saveSettings: step("save"), restart: step("restart") };
    return { steps, update, deps };
  };

  it("saves the settings before installing: on Windows the installer ends the app itself", async () => {
    const { steps, update, deps } = setUp();
    expect(await installUpdate(update, deps)).toBe("installed");
    expect(steps).toEqual(["download", "save", "install", "restart"]);
  });

  it("does not restart a till where a sale was started during the download", async () => {
    const { steps, update, deps } = setUp();
    deps.canInstall.mockReturnValue(false);
    expect(await installUpdate(update, deps)).toBe("sale_open");
    expect(steps).toEqual(["download"]);
  });

  it("installs without downloading again once that sale is done", async () => {
    const { steps, update, deps } = setUp();
    expect(await installUpdate(update, deps, { isDownloaded: true })).toBe("installed");
    expect(steps).toEqual(["save", "install", "restart"]);
  });
});
