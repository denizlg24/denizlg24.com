import Link from "next/link";
import type { ReactNode } from "react";
import { ThemeSync } from "@/components/admin/theme-sync";
import { BrandGlyph } from "@/components/brand-glyph";
import type { Identity } from "@/lib/db";

/** The masthead and page frame shared by /account and /purchases. */
export function AccountShell({
  user,
  theme,
  current,
  children,
}: {
  user: Identity;
  theme: "light" | "dark" | "system" | "terminal";
  current: "account" | "purchases";
  children: ReactNode;
}) {
  const links = [
    { href: "/account", label: "Account", id: "account" },
    ...(user.demo
      ? []
      : [{ href: "/purchases", label: "Purchases", id: "purchases" }]),
  ];
  return (
    <div className="admin">
      <ThemeSync theme={theme} />
      <header className="admin-masthead">
        <Link href="/" className="brand">
          <span className="brand-mark" aria-hidden>
            <BrandGlyph size={15} />
          </span>
          <span className="brand-name">Stockwatcher</span>
        </Link>
        <nav aria-label="Account">
          <Link href="/">Back to the desk</Link>
          {links.map((link) => (
            <Link
              key={link.id}
              href={link.href}
              aria-current={current === link.id ? "page" : undefined}
            >
              {link.label}
            </Link>
          ))}
        </nav>
        <span className="admin-masthead-meta">
          {user.name}
          {user.email ? ` · ${user.email}` : ""}
        </span>
      </header>
      <main className="admin-page">{children}</main>
    </div>
  );
}
