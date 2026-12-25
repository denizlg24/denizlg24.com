import Link from "next/link";

import { auth } from "@/lib/auth";
import type { Viewer } from "@/lib/viewer";

export function Header({
  viewer,
  current,
}: {
  viewer: Viewer;
  current: "print" | "printers";
}) {
  const link = (active: boolean) =>
    `flex min-h-11 items-center border-b-2 ${active ? "border-ink font-semibold" : "border-transparent text-muted hover:text-ink"}`;
  return (
    <header className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-7 gap-y-1 px-5 pt-5 sm:px-8 sm:pt-8">
      <nav className="flex gap-7" aria-label="Main">
        <Link
          href="/"
          className={link(current === "print")}
          aria-current={current === "print" ? "page" : undefined}
        >
          Print
        </Link>
        <Link
          href="/printers"
          className={link(current === "printers")}
          aria-current={current === "printers" ? "page" : undefined}
        >
          Printers
        </Link>
      </nav>
      <p className="ml-auto flex items-center gap-4 text-[15px] text-muted">
        <Link
          href="/welcome"
          className="flex min-h-11 items-center hover:text-ink"
          title="Change your name"
        >
          {viewer.name}
        </Link>
        <a
          href={auth.logoutUrl()}
          className="flex min-h-11 items-center hover:text-ink"
        >
          Sign out
        </a>
      </p>
    </header>
  );
}
