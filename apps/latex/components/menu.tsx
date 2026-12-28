"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export interface MenuItem {
  label: string;
  run?: () => void;
  href?: string;
  danger?: boolean;
}
export type MenuItems = (MenuItem | null | false)[];

function Items({
  id,
  label,
  items,
  within,
  onClose,
}: {
  id?: string;
  label: string;
  items: MenuItems;
  /** Pressing inside this does not count as leaving the menu. */
  within: RefObject<HTMLElement | null>;
  onClose: (returnFocus: boolean) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    list.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !within.current?.contains(event.target)
      )
        close.current(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [within]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose(true);
      return;
    }
    if (event.key === "Tab") return onClose(false);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const all = [
      ...(list.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []),
    ];
    const { activeElement } = document;
    const at =
      activeElement instanceof HTMLElement ? all.indexOf(activeElement) : -1;
    all[(at + step + all.length) % all.length]?.focus();
  };

  return (
    <div
      className="menu-list"
      role="menu"
      id={id}
      aria-label={label}
      tabIndex={-1}
      ref={list}
      onKeyDown={onKeyDown}
    >
      {items.map((item) => {
        if (!item) return null;
        const kind = item.danger ? "danger" : undefined;
        return item.href ? (
          <a
            key={item.label}
            role="menuitem"
            className={kind}
            href={item.href}
            onClick={() => onClose(false)}
          >
            {item.label}
          </a>
        ) : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={kind}
            onClick={() => {
              onClose(false);
              item.run?.();
            }}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export function Menu({
  label,
  trigger,
  items,
  className = "icon-button",
}: {
  label: string;
  trigger: ReactNode;
  items: MenuItems;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <span className="menu" ref={root}>
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {trigger}
      </button>
      {open && (
        <Items
          id={id}
          label={label}
          items={items}
          within={root}
          onClose={(returnFocus) => {
            setOpen(false);
            if (returnFocus) button.current?.focus();
          }}
        />
      )}
    </span>
  );
}

export interface OpenMenu {
  label: string;
  items: MenuItems;
  x: number;
  y: number;
  /** Has the focus again when the menu is dismissed. */
  from: HTMLElement | null;
}

const EDGE = 8;

/** A menu where the pointer is, kept inside the window. */
export function MenuAt({
  menu,
  onClose,
}: {
  menu: OpenMenu;
  onClose: () => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = holder.current;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    const left = Math.min(menu.x, innerWidth - width - EDGE);
    const top = Math.min(menu.y, innerHeight - height - EDGE);
    element.style.left = `${Math.max(EDGE, left)}px`;
    element.style.top = `${Math.max(EDGE, top)}px`;
  }, [menu]);
  useEffect(() => {
    // It points at a place on the page, which has now moved.
    const away = () => onClose();
    addEventListener("resize", away);
    addEventListener("blur", away);
    return () => {
      removeEventListener("resize", away);
      removeEventListener("blur", away);
    };
  }, [onClose]);
  return (
    <div className="menu-at" ref={holder}>
      <Items
        label={menu.label}
        items={menu.items}
        within={holder}
        onClose={(returnFocus) => {
          onClose();
          if (returnFocus) menu.from?.focus();
        }}
      />
    </div>
  );
}
