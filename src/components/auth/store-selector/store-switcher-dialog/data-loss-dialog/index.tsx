import React from "react";
import { Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";

type Props = {
  /** Null while there is nothing to ask. */
  answer: ((confirmed: boolean) => void) | null;
};

const DataLossDialog: React.FC<Props> = ({ answer }) => {
  const { t } = useTranslation();

  return (
    <Dialog open={!!answer} onOpenChange={(isOpen) => !isOpen && answer?.(false)}>
      <DialogContent className="max-w-lg p-6 md:p-8">
        <div className="flex flex-col items-center gap-4 text-center">
          <div className="flex size-14 items-center justify-center rounded-full bg-danger-subtle">
            <Trash2 className="size-7 text-danger-text" />
          </div>
          <DialogTitle className="text-2xl font-semibold">{t("auth.data_loss_title")}</DialogTitle>
          <DialogDescription className="text-base text-fg-muted">{t("auth.data_loss_message")}</DialogDescription>
        </div>

        <div className="flex flex-col gap-3 pt-6">
          <Button type="button" size="xl" variant="destructive" onClick={() => answer?.(true)} className="text-base">
            {t("auth.data_loss_confirm")}
          </Button>
          <Button type="button" size="lg" variant="outline" onClick={() => answer?.(false)} className="h-16 text-base">
            {t("common.cancel")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default DataLossDialog;
