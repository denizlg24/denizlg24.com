import type { Metadata, Viewport } from "next";
import { Host_Grotesk, Martian_Mono } from "next/font/google";
import Link from "next/link";
import type { ReactNode } from "react";
import { CONTACT } from "@/lib/facts";
import "./globals.css";

const sans = Host_Grotesk({
  subsets: ["latin", "latin-ext"],
  variable: "--sans",
});
const mono = Martian_Mono({
  subsets: ["latin", "latin-ext"],
  variable: "--mono",
});

const description =
  "An AI accelerator with the whole language model in on-chip memory. Load new weights and the same chip runs a different model.";

export const metadata: Metadata = {
  metadataBase: new URL("https://aznik.denizlg24.com"),
  title: { default: "Aznik, rewritable AI silicon", template: "%s | Aznik" },
  description,
  openGraph: { type: "website", siteName: "Aznik", description },
  twitter: { card: "summary_large_image" },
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
            <a href={CONTACT}>Contact</a>
          </nav>
        </header>
        <main id="main">{children}</main>
        <footer>
          <Link className="mark" href="/">
            aznik
          </Link>
          <nav>
            <Link href="/products">Products</Link>
            <a href={CONTACT}>Contact</a>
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
