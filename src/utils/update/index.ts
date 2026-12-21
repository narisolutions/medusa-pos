/** How often a till that stays open checks for an update after the startup check. */
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Whether installing (which restarts the app) is safe now. A cart with items or a parked
 * draft bound to it is a sale in progress — including one mid-payment — and a restart
 * would drop the payment step; an open register session survives the restart in storage.
 */
const canInstallUpdateNow = (cart: { itemCount: number; draftOrderId: string | null }): boolean =>
  cart.itemCount === 0 && !cart.draftOrderId;

type InstallableUpdate<Progress> = {
  download: (onProgress?: (event: Progress) => void) => Promise<void>;
  install: () => Promise<void>;
};

type InstallDeps<Progress> = {
  canInstall: () => boolean;
  saveSettings: () => Promise<void>;
  restart: () => Promise<void>;
  onProgress?: (event: Progress) => void;
};

/**
 * Downloads an update and installs it, unless a sale was started meanwhile: "sale_open"
 * means it is downloaded and waiting.
 */
const installUpdate = async <Progress>(
  update: InstallableUpdate<Progress>,
  deps: InstallDeps<Progress>,
  { isDownloaded = false }: { isDownloaded?: boolean } = {}
): Promise<"installed" | "sale_open"> => {
  if (!isDownloaded) await update.download(deps.onProgress);
  if (!deps.canInstall()) return "sale_open";
  // Before installing: on Windows the installer ends the app itself.
  await deps.saveSettings();
  await update.install();
  await deps.restart();
  return "installed";
};

export { UPDATE_CHECK_INTERVAL_MS, canInstallUpdateNow, installUpdate };
