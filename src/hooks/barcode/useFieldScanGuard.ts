import { useState } from "react";
import { trackFieldKeys } from "@/utils/pos/barcode/wedge";

interface UseFieldScanGuardProps {
  value: string;
  onChange: (value: string) => void;
  onScan: () => void;
}

/** For a typed field a scanner may hit: puts back what was there before the scan, and reports it. */
const useFieldScanGuard = ({ value, onChange, onScan }: UseFieldScanGuardProps) => {
  const [readKey] = useState(trackFieldKeys);

  return (event: React.KeyboardEvent): void => {
    const before = readKey(event.key, event.timeStamp, value);
    if (before === null) return;
    event.preventDefault();
    onChange(before);
    onScan();
  };
};

export { useFieldScanGuard };
