"use client";

import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { CloseIcon } from "./icons";

/** The platform's own modal: focus is held, Escape closes, the page is inert. */
export function Dialog({
  open,
  onClose,
  title,
  size = "wide",
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  size?: "wide" | "small";
  children: ReactNode;
}) {
  const element = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => {
    const dialog = element.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={element}
      className={`dialog ${size}`}
      aria-labelledby={label}
      onClose={onClose}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {open && (
        <div className="dialog-body">
          <header>
            <h2 id={label}>{title}</h2>
            <button
              type="button"
              className="icon-button"
              aria-label="Close"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </header>
          {children}
        </div>
      )}
    </dialog>
  );
}

interface Question {
  title: string;
  body: string;
  action: string;
  run: () => void | Promise<void>;
}

export function useConfirm() {
  const [question, setQuestion] = useState<Question | null>(null);
  const close = useCallback(() => setQuestion(null), []);
  const element = (
    <Dialog
      open={question !== null}
      onClose={close}
      title={question?.title ?? ""}
      size="small"
    >
      <p>{question?.body}</p>
      <div className="row end">
        <button type="button" className="quiet-button" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="button danger"
          onClick={() => {
            void question?.run();
            close();
          }}
        >
          {question?.action}
        </button>
      </div>
    </Dialog>
  );
  return { confirm: setQuestion, element };
}
