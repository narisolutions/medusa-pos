import React, { useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FitText } from "@/components/ui/fit-text";
import { useWhatsNew } from "@/hooks/whats-new/useWhatsNew";
import { useTranslation } from "@/i18n";
import { notesFor } from "@/utils/whats-new";

/** The app's version, and what changed in it: a dot until the notes are opened on this till. */
const WhatsNew: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { releases, hasUnread, markSeen } = useWhatsNew();
  const [isOpen, setIsOpen] = useState(false);

  const version = (
    <span className="text-sm text-fg-subtle font-mono">v{import.meta.env.VITE_APP_VERSION || "0.0.0"}</span>
  );
  if (releases.length === 0) return <div className="text-center pb-4">{version}</div>;

  const handleOpen = () => {
    setIsOpen(true);
    markSeen();
  };

  return (
    <div className="px-2 pb-4">
      <Button
        variant="ghost"
        onClick={handleOpen}
        className="flex h-auto min-h-tap-xl w-full flex-col items-center justify-center gap-1 rounded-md px-2 py-2 text-center"
      >
        <span className="relative">
          <Sparkles className="size-7 text-fg-muted" aria-hidden />
          {hasUnread && (
            <span className="absolute -top-1 -right-2 size-4 rounded-full bg-primary ring-2 ring-surface">
              <span className="sr-only">{t("whats_new.unread")}</span>
            </span>
          )}
        </span>
        <FitText className="w-full text-base font-medium text-fg-muted leading-tight text-center">
          {t("whats_new.title")}
        </FitText>
        {version}
      </Button>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col">
          <DialogHeader>
            <DialogTitle className="text-2xl">{t("whats_new.title")}</DialogTitle>
            <DialogDescription className="sr-only">{t("whats_new.title")}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 space-y-8 overflow-y-auto pr-2">
            {releases.map((release) => (
              <section key={release.version} className="space-y-4">
                <h3 className="text-lg font-semibold text-fg-muted">
                  {t("whats_new.version", { version: release.version })}
                </h3>
                <ul className="space-y-4">
                  {notesFor(release, i18n.language).map((note) => (
                    <li key={note.title} className="rounded-lg bg-surface-muted p-4">
                      <p className="text-lg font-semibold text-fg">{note.title}</p>
                      <p className="mt-1 text-base text-fg-muted">{note.text}</p>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <DialogFooter>
            <Button size="lg" className="w-full" onClick={() => setIsOpen(false)}>
              {t("common.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default WhatsNew;
