import Link from "next/link";
import type { ReactNode } from "react";

export const CONTACT = "geral@oceaninformatix.com";

export const Contact = () => <a href={`mailto:${CONTACT}`}>{CONTACT}</a>;

export function Legal({
  title,
  updated,
  children,
}: {
  title: string;
  updated: string;
  children: ReactNode;
}) {
  return (
    <div className="legal">
      <header>
        <Link href="/">latex.denizlg24.com</Link>
        <nav aria-label="Policies">
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
        </nav>
      </header>
      <main>
        <h1>{title}</h1>
        <p>Last changed {updated}</p>
        {children}
      </main>
    </div>
  );
}
