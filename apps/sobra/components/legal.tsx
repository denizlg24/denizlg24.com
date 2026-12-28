import Link from "next/link";
import type { ReactNode } from "react";

const CONTACT = "geral@oceaninformatix.com";
const UPDATED = "28 December 2026";

export const Contact = () => <a href={`mailto:${CONTACT}`}>{CONTACT}</a>;

export function LegalLinks() {
  return (
    <nav aria-label="Policies" className="flex gap-5 text-muted">
      <Link href="/privacy" className="hover:text-ink">
        Privacy
      </Link>
      <Link href="/terms" className="hover:text-ink">
        Terms
      </Link>
    </nav>
  );
}

export function Legal({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="wrap max-w-[760px] py-8 md:py-12">
      <header className="flex flex-wrap items-baseline justify-between gap-4 border-b border-line pb-5">
        <Link href="/" className="text-[19px] font-bold">
          Sobra
        </Link>
        <LegalLinks />
      </header>
      <main className="legal">
        <h1>{title}</h1>
        <p className="text-muted">Last changed {UPDATED}</p>
        {children}
      </main>
    </div>
  );
}
