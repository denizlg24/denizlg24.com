"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const links = [
  ["/projects", "Work"],
  ["/blog", "Writing"],
  ["/now", "Now"],
  ["/contact", "Contact"],
] as const;

export function Nav() {
  const pathname = usePathname();
  return (
    <nav className="bar" aria-label="Main">
      <Link className="mark" href="/">
        denizlg24.com
      </Link>
      {links.map(([href, label]) => (
        <Link
          key={href}
          href={href}
          aria-current={
            pathname === href || pathname.startsWith(`${href}/`)
              ? "page"
              : undefined
          }
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
