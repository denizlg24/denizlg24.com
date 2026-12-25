import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk } from "next/font/google";

import "./globals.css";

const hanken = Hanken_Grotesk({
  variable: "--font-hanken",
  subsets: ["latin", "latin-ext"],
});

export const metadata: Metadata = {
  title: { default: "Print", template: "%s · Print" },
  description: "The family’s printers",
  applicationName: "Print",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "Print" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#141414" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${hanken.variable} antialiased`}>
      <body className="min-h-dvh font-sans text-[17px] leading-relaxed">
        {children}
      </body>
    </html>
  );
}
