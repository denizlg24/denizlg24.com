import type { Metadata, Viewport } from "next";
import { Host_Grotesk, Martian_Mono } from "next/font/google";
import Link from "next/link";
import type { ReactNode } from "react";
import { SITE_DESCRIPTION, SITE_TITLE, SITE_URL } from "@/lib/metadata";
import "./globals.css";

const sans = Host_Grotesk({
  subsets: ["latin", "latin-ext"],
  variable: "--sans",
});
const mono = Martian_Mono({
  subsets: ["latin", "latin-ext"],
  variable: "--mono",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_TITLE, template: "%s | Aznik" },
  description: SITE_DESCRIPTION,
  applicationName: "Aznik",
  authors: [{ name: "Deniz Lopes Güneş", url: "https://denizlg24.com" }],
  creator: "Deniz Lopes Güneş",
  category: "technology",
  formatDetection: { telephone: false },
  openGraph: {
    type: "website",
    siteName: "Aznik",
    locale: "en_US",
    url: "/",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    creator: "@denizlg24",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
};

export const viewport: Viewport = { themeColor: "#cfd7d1" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <a className="skip" href="#main">
          Skip to content
        </a>
        <header>
          <Link className="mark" href="/">
            aznik
          </Link>
          <nav>
            <Link href="/products">Products</Link>
            <Link href="/contact">Contact</Link>
          </nav>
        </header>
        <main id="main">{children}</main>
        <footer>
          <Link className="mark" href="/">
            aznik
          </Link>
          <nav>
            <Link href="/products">Products</Link>
            <Link href="/contact">Contact</Link>
            <Link href="/privacy">Privacy</Link>
            <Link href="/terms">Terms</Link>
            <a href="https://denizlg24.com">Deniz Lopes Güneş</a>
          </nav>
          <p>
            Tile photographs from{" "}
            <a href="https://commons.wikimedia.org/wiki/File:Prizor_iz_Sintre_3.9.2024.jpg">
              Sintra
            </a>{" "}
            and{" "}
            <a href="https://commons.wikimedia.org/wiki/File:Azulejos_in_Belem.jpg">
              Belém
            </a>
            , CC0.
          </p>
        </footer>
      </body>
    </html>
  );
}
