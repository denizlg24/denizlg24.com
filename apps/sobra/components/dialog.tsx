"use client";

import { type ReactNode, useEffect, useRef } from "react";

/**
 * Mount it to open it. It fills a phone and is wide elsewhere; `body` scrolls
 * while the title and `footer` stay put.
 */
export function Dialog({
  title,
  onClose,
  footer,
  action,
  onSubmit,
  tall = false,
  children,
}: {
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  /** Sits beside the close button. */
  action?: ReactNode;
  onSubmit?: () => void;
  /** Its full height however little it holds, so a search does not move it. */
  tall?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    dialog?.showModal();
    // Left alone, the browser would focus the close button. A phone's keyboard
    // stays down until a field is tapped.
    const field = dialog?.querySelector<HTMLElement>("[data-focus]");
    if (field && window.matchMedia("(pointer: fine)").matches) field.focus();
    else dialog?.focus();
    // The dialog leaves the page as it closes, too early for the browser to
    // hand focus back by itself.
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);
  const Body = onSubmit ? "form" : "div";
  return (
    <dialog
      ref={ref}
      aria-label={title}
      tabIndex={-1}
      onCancel={(event) => {
        // React passes on the cancel of a dialog opened from this one.
        if (event.target !== ref.current) return;
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === ref.current) onClose();
      }}
      className={`m-auto h-dvh max-h-none w-full max-w-none overflow-hidden outline-none bg-ground ${tall ? "md:h-[88dvh]" : "md:h-auto"} md:max-h-[88dvh] md:max-w-3xl md:rounded-[6px] md:shadow-[0_24px_60px_-12px_rgb(0_0_0/0.35)]`}
    >
      <Body
        className="flex h-full flex-col md:max-h-[88dvh]"
        noValidate={onSubmit ? true : undefined}
        onSubmit={
          onSubmit
            ? (event: React.SyntheticEvent) => {
                event.preventDefault();
                onSubmit();
              }
            : undefined
        }
      >
        <header className="flex items-center justify-between gap-4 px-5 pt-[max(12px,env(safe-area-inset-top))] pb-2 md:px-8 md:pt-6">
          <h2 className="text-[26px] leading-tight font-bold tracking-[-0.02em]">
            {title}
          </h2>
          <div className="flex shrink-0 items-center gap-5">
            {action}
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 font-semibold underline decoration-before underline-offset-[3px] hover:decoration-ink"
            >
              Close
            </button>
          </div>
        </header>
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 pt-3 pb-7 md:px-8">
          {children}
        </div>
        {footer ? (
          <footer className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line px-5 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] md:px-8 md:py-4">
            {footer}
          </footer>
        ) : null}
      </Body>
    </dialog>
  );
}
