"use client";

import { Dialog } from "@base-ui/react/dialog";
import { quickEntryHandle } from "@/components/quick-entry/quick-entry-handle";
import type { QuickEntryPayload } from "@/lib/quick-entry";

/** Abre el sheet de ingreso rápido. Base UI devuelve el foco a este botón al cerrar. */
export function QuickEntryTrigger({
  payload,
  className,
  children,
  "aria-label": ariaLabel,
}: {
  payload: QuickEntryPayload;
  className?: string;
  children: React.ReactNode;
  "aria-label"?: string;
}) {
  return (
    <Dialog.Trigger
      handle={quickEntryHandle}
      payload={payload}
      className={className}
      aria-label={ariaLabel}
    >
      {children}
    </Dialog.Trigger>
  );
}
