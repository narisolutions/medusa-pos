const MIME_MAP: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
  webp: "image/webp",
};

// Bytes go to String.fromCharCode as arguments, and a whole logo is more than a call can take.
const CHUNK_BYTES = 8 * 1024;

/** The picked logo as the data URL the store settings save. */
const logoDataUrl = (bytes: Uint8Array, filename: string): string => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK_BYTES) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK_BYTES));
  }
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  return `data:${MIME_MAP[extension] ?? "image/png"};base64,${btoa(binary)}`;
};

export { logoDataUrl };
