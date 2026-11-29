"use client";

import { useEffect, useRef, type ReactNode } from "react";

type DialogProps = {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  describedBy?: string;
  className?: string;
  children: ReactNode;
  closeOnBackdrop?: boolean;
  dismissDisabled?: boolean;
};

/** Native modal primitive with focus containment, Escape, and focus restoration. */
export function Dialog({
  open,
  onClose,
  labelledBy,
  describedBy,
  className = "",
  children,
  closeOnBackdrop = false,
  dismissDisabled = false,
}: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
      dialog.showModal();
      const initialFocus = dialog.querySelector<HTMLElement>(
        "[data-dialog-initial-focus], h1, h2, h3, [role='heading']",
      );
      if (initialFocus) {
        const hadTabIndex = initialFocus.hasAttribute("tabindex");
        const priorTabIndex = initialFocus.getAttribute("tabindex");
        if (!hadTabIndex) initialFocus.tabIndex = -1;
        initialFocus.focus({ preventScroll: true });
        if (!hadTabIndex) {
          initialFocus.addEventListener("blur", () => initialFocus.removeAttribute("tabindex"), { once: true });
        } else if (priorTabIndex !== null) {
          initialFocus.setAttribute("tabindex", priorTabIndex);
        }
      }
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className={`vf-dialog ${className}`.trim()}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      onClose={() => {
        returnFocusRef.current?.focus({ preventScroll: true });
        onCloseRef.current();
      }}
      onCancel={(event) => {
        if (dismissDisabled) event.preventDefault();
      }}
      onClick={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) {
          dialogRef.current?.close();
        }
      }}
    >
      {children}
    </dialog>
  );
}
