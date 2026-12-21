import { describe, expect, it } from "vitest";
import { logoDataUrl } from "@/utils/settings/store/logo";
import constants from "@/utils/constants";

describe("logoDataUrl", () => {
  it("converts the largest logo allowed, byte for byte", () => {
    const bytes = Uint8Array.from({ length: constants.MAX_LOGO_BYTES }, (_, i) => (i * 7) % 256);
    const [head, base64] = logoDataUrl(bytes, "/home/till/Logo.PNG").split(",");
    expect(head).toBe("data:image/png;base64");
    expect(Buffer.from(base64, "base64").equals(Buffer.from(bytes))).toBe(true);
  });

  it("names the type from the file, and takes an unknown one for a PNG", () => {
    const type = (file: string) => logoDataUrl(new Uint8Array([1]), file).slice(5).split(";")[0];
    expect([type("a.jpg"), type("a.jpeg"), type("a.svg"), type("a.webp"), type("logo")]).toEqual([
      "image/jpeg",
      "image/jpeg",
      "image/svg+xml",
      "image/webp",
      "image/png",
    ]);
  });
});
