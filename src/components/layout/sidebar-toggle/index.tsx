import React from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSidebar } from "@/components/ui/sidebar";
import { useWhatsNew } from "@/hooks/whats-new/useWhatsNew";
import { useTranslation } from "@/i18n";

/**
 * The one control that folds and unfolds the sidebar, pinned to the same spot on screen
 * in both states, so the cashier's hand finds it without looking. Open, it sits centred
 * in the sidebar's top bar; folded, the header leaves the same place free for it.
 */
const SidebarToggle: React.FC = () => {
  const { t } = useTranslation();
  const { open, openMobile, isMobile, toggleSidebar } = useSidebar();
  const isOpen = isMobile ? openMobile : open;
  const { hasUnread } = useWhatsNew();
  // Folded, the sidebar hides the "What's new" button and its dot.
  const showDot = hasUnread && !isOpen;
  const label = isOpen ? t("nav.collapse") : t("nav.expand");

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={toggleSidebar}
      aria-label={showDot ? `${label}, ${t("whats_new.unread")}` : label}
      aria-expanded={isOpen}
      className="fixed top-6 left-9 z-30"
    >
      {isOpen ? <PanelLeftClose className="size-7" /> : <PanelLeftOpen className="size-7" />}
      {showDot && <span aria-hidden className="absolute top-0.5 right-0.5 size-4 rounded-full bg-primary ring-2 ring-surface" />}
    </Button>
  );
};

export default SidebarToggle;
