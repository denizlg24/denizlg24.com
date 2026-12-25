"use client";

import { cn } from "@repo/ui/utils";
import { Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { AccountLinks, AccountSlot } from "@/app/_landing/account-menu";
import { container, GetTheApp, sitePages } from "@/app/_landing/site";

const DESKTOP_NAV = sitePages.filter(
  (page) =>
    page.href === "/features" ||
    page.href === "/coach" ||
    page.href === "/recipes",
);

function currentFor(pathname: string, href: string) {
  return pathname === href ? "page" : undefined;
}

export function SiteHeader() {
  const pathname = usePathname();
  // Remembering which page the menu was opened on closes it on navigation
  // without an effect that has to watch the path.
  const [menuOpenOn, setMenuOpenOn] = useState<string | null>(null);
  const open = menuOpenOn === pathname;
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = () => setMenuOpenOn(null);
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close();
      toggle.current?.focus();
    };
    const wide = window.matchMedia("(min-width: 640px)");
    const onWide = (event: MediaQueryListEvent) => {
      if (event.matches) close();
    };

    window.addEventListener("keydown", onKeyDown);
    wide.addEventListener("change", onWide);
    return () => {
      root.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      wide.removeEventListener("change", onWide);
    };
  }, [open]);

  const closeMenu = () => setMenuOpenOn(null);

  return (
    <>
      <header className="site-header sticky top-0 z-50" data-menu-open={open}>
        <div
          className={cn(
            container,
            "flex h-16 max-w-[96rem] items-center gap-2",
          )}
        >
          <Link
            href="/"
            className="-m-1 mr-auto flex items-center rounded-lg p-1 sm:mr-6"
            aria-label="Macros home"
            aria-current={currentFor(pathname, "/")}
            onClick={closeMenu}
          >
            <span className="text-[1.6rem] leading-none font-extrabold tracking-[-0.03em]">
              Macros
            </span>
          </Link>
          <nav aria-label="Main" className="mr-auto hidden sm:block">
            <ul className="flex items-center gap-1">
              {DESKTOP_NAV.map((page) => (
                <li key={page.href}>
                  <Link
                    href={page.href}
                    aria-current={currentFor(pathname, page.href)}
                    className="rounded-full px-3 py-1.5 text-[17px] font-medium decoration-2 underline-offset-[6px] hover:underline aria-[current=page]:font-bold aria-[current=page]:underline"
                  >
                    {page.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <AccountSlot />
          <Link
            href="/download"
            aria-current={currentFor(pathname, "/download")}
            onClick={closeMenu}
            className="inline-flex h-9 items-center rounded-full bg-white px-4 text-base font-bold text-[#1b0f0a] transition-opacity hover:opacity-85"
          >
            Get Macros
          </Link>
          <button
            ref={toggle}
            type="button"
            aria-label="Menu"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setMenuOpenOn(open ? null : pathname)}
            className="-mr-2 flex size-10 items-center justify-center rounded-full transition-colors hover:bg-foreground/6 sm:hidden"
          >
            {open ? (
              <X aria-hidden="true" className="size-5" strokeWidth={2.2} />
            ) : (
              <Menu aria-hidden="true" className="size-5" strokeWidth={2.2} />
            )}
          </button>
        </div>
      </header>

      {/* Outside the header: its backdrop filter would make it the box a
          fixed child is positioned against. */}
      <div
        id={panelId}
        hidden={!open}
        className="menu-panel fixed inset-x-0 top-16 bottom-0 z-40 overflow-y-auto border-t bg-background sm:hidden"
      >
        <div className={cn(container, "flex min-h-full flex-col pt-4 pb-10")}>
          <nav aria-label="Main">
            <ul className="flex flex-col">
              {sitePages.map((page) => (
                <li key={page.href} className="border-b">
                  <Link
                    href={page.href}
                    aria-current={currentFor(pathname, page.href)}
                    onClick={closeMenu}
                    className="flex items-center justify-between py-4 text-[2rem] leading-tight font-extrabold tracking-[-0.03em] aria-[current=page]:underline aria-[current=page]:decoration-4 aria-[current=page]:underline-offset-8"
                  >
                    {page.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <div onClick={closeMenu}>
            <GetTheApp className="mt-10 [&>*]:w-full" />
          </div>
          <AccountLinks onNavigate={closeMenu} />
          <ul className="mt-auto flex gap-6 pt-10 text-base">
            <li>
              <Link
                href="/terms"
                onClick={closeMenu}
                className="hover:text-foreground"
              >
                Terms
              </Link>
            </li>
            <li>
              <Link
                href="/privacy"
                onClick={closeMenu}
                className="hover:text-foreground"
              >
                Privacy
              </Link>
            </li>
          </ul>
        </div>
      </div>
    </>
  );
}
