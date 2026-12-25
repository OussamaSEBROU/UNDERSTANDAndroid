import { X } from "lucide-react";
import type { ReactNode } from "react";

type Props = { title: string; dir: "rtl" | "ltr"; onClose: () => void; children: ReactNode };

export function GlassSheet({ title, dir, onClose, children }: Props) {
  return (
    <div className="g-sheet" dir={dir}>
      <button type="button" className="g-sheet-shade" onClick={onClose} aria-label="close" tabIndex={-1} />
      <div className="g-sheet-panel" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button type="button" className="g-icon-btn" onClick={onClose} aria-label="close"><X className="size-4" /></button>
        </header>
        {children}
      </div>
    </div>
  );
}
