import { useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/config/query";
import whatsNew from "@/i18n/whats-new";
import storage from "@/utils/storage";
import { hasUnreadNotes, releasesUpTo } from "@/utils/whats-new";

const releases = releasesUpTo(whatsNew, import.meta.env.VITE_APP_VERSION);

/** The release notes for this till's version, and whether it still has some to open. */
const useWhatsNew = () => {
  const queryClient = useQueryClient();
  const { data: seen } = useQuery<string | null>({
    queryKey: queryKeys.whatsNewSeen,
    queryFn: async () => (await storage.getItem("whats_new_seen")) ?? null,
    staleTime: Infinity,
  });
  // Until storage is read, no dot: it must not flash on every start.
  const hasUnread = seen !== undefined && hasUnreadNotes(releases, seen);

  const markSeen = () => {
    if (!hasUnread) return;
    const { version } = releases[0];
    queryClient.setQueryData(queryKeys.whatsNewSeen, version);
    void storage.setItem("whats_new_seen", version);
  };

  return { releases, hasUnread, markSeen };
};

export { useWhatsNew };
