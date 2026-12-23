"use client";
import { useEffect, useRef, type ReactNode } from "react";

export function PlanDialog({ open, suspended = false, title, onClose, children }: { open: boolean; suspended?: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (open && !suspended && dialog && !dialog.open) dialog.showModal();
    else if ((!open || suspended) && dialog?.open) dialog.close();
  }, [open, suspended]);
  return <dialog ref={ref} className="settings-plan-dialog" onCancel={event => {
    // React bubbles nested checkout events. Only dismiss this dialog on its own Escape.
    if (event.target === event.currentTarget) onClose();
  }} aria-label={title}>
    <header><h2>{title}</h2><button type="button" onClick={onClose} aria-label="Close">×</button></header>
    {open ? children : null}
  </dialog>;
}
