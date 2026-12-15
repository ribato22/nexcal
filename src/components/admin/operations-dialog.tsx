"use client";

import { useEffect, useRef, type ReactNode } from "react";

export function OperationsDialog({ label, onClose, children, className }: {
  label: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const active = document.activeElement;
    const trigger = active instanceof HTMLButtonElement ? active :
      dialog?.closest("[data-dialog-host]")?.querySelector<HTMLButtonElement>("button[aria-expanded]");
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  return (
    <dialog ref={ref} aria-label={label} className={className ? "ops-dialog " + className : "ops-dialog"} onCancel={event => {
      event.preventDefault();
      ref.current?.close();
      onClose();
    }}>
      {children}
    </dialog>
  );
}
