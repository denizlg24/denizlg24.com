import type { Metadata, Viewport } from "next";
import { Instrument_Sans } from "next/font/google";
import Link from "next/link";
import type { ReactNode } from "react";
import { Nav } from "@/components/nav";
import { SITE_URL } from "@/lib/profile";
import "./globals.css";

const sans = Instrument_Sans({
  subsets: ["latin", "latin-ext"],
  variable: "--font-sans",
  display: "swap",
});

const description =
  "Deniz Lopes Güneş, AI Engineer at Pandora in Copenhagen and MSc student at DTU specialising in chip design and hardware/software co-design.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Deniz Lopes Güneş, AI Engineer",
    template: "%s | Deniz Lopes Güneş",
  },
  description,
  authors: [{ name: "Deniz Lopes Güneş", url: SITE_URL }],
  creator: "Deniz Lopes Güneş",
  openGraph: {
    type: "website",
    locale: "en_US",
    url: SITE_URL,
    siteName: "Deniz Lopes Güneş",
    title: "Deniz Lopes Güneş, AI Engineer",
    description,
  },
  twitter: { card: "summary_large_image", creator: "@denizlg24" },
  icons: { apple: "/apple-touch-icon.png" },
};

export const viewport: Viewport = { themeColor: "#e6e8ea" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={sans.variable}>
      <body>
        <a className="skip" href="#main">
          Skip to content
        </a>
        <Nav />
        <main id="main">{children}</main>
        <footer className="foot">
          <code>ssh me.denizlg24.com</code>
          <a href="https://status.denizlg24.com">Status</a>
          <Link href="/privacy-policy">Privacy</Link>
        </footer>
      </body>
    </html>
  );
}
