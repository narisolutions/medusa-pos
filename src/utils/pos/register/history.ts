import storage from "@/utils/storage";
import { logger, safeStringify } from "@/utils/logger";
import type { RegisterSession } from "@/types/register";

const HISTORY_LIMIT = 100;

const readHistory = () => storage.getItemOrThrow<RegisterSession[]>("closed_register_sessions");

/** Adds a closed shift to the history; never throws, so the close itself still goes through. */
const archiveClosedSession = async (closed: RegisterSession): Promise<void> => {
  try {
    // A failed read must not pass for an empty history: saving over it would erase every earlier shift.
    const history = (await readHistory().catch(readHistory)) ?? [];
    await storage.setItem("closed_register_sessions", [closed, ...history].slice(0, HISTORY_LIMIT));
  } catch (error) {
    void logger.error(`Closed shift was not added to the history: ${safeStringify(error)}`);
  }
};

export { archiveClosedSession, HISTORY_LIMIT };
