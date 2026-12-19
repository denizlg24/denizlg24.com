import { TooltipProvider } from "@repo/ui/tooltip";
import type { Metadata, Viewport } from "next";
import { Calistoga, Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geist = Geist({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-geist",
});
const geistMono = Geist_Mono({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-geist-mono",
});
const calistoga = Calistoga({
  subsets: ["latin"],
  weight: "400",
  display: "swap",
  variable: "--font-calistoga",
});
const origin = process.env.STATUS_PUBLIC_URL ?? "https://status.denizlg24.com";
export const metadata: Metadata = {
  metadataBase: new URL(origin),
  title: {
    default: "deniz status — Service health",
    template: "%s — deniz status",
  },
  description: "Service health, uptime history, backups, and incidents.",
  applicationName: "deniz status",
  alternates: { canonical: "/" },
  icons: {
    icon: [
      { url: "/favicon.ico" },
      { url: "/status-icon.png", type: "image/png" },
    ],
    apple: "/status-icon.png",
  },
  openGraph: {
    type: "website",
    siteName: "deniz status",
    locale: "en_GB",
    title: "deniz status",
    description: "Service health, uptime history, backups, and incidents.",
  },
  twitter: { card: "summary_large_image", title: "deniz status" },
  robots: { index: true, follow: true },
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f9f8f6" },
    { media: "(prefers-color-scheme: dark)", color: "#303630" },
  ],
  colorScheme: "light dark",
};
const theme = `try{var t=localStorage.getItem('deniz-status-theme');document.documentElement.classList.toggle('dark',t==='dark'||(!t&&matchMedia('(prefers-color-scheme:dark)').matches))}catch{}`;
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${geist.variable} ${geistMono.variable} ${calistoga.variable} h-full`}
      suppressHydrationWarning
    >
      <body className="flex min-h-full flex-col">
        <script dangerouslySetInnerHTML={{ __html: theme }} />
        <TooltipProvider delayDuration={120}>{children}</TooltipProvider>
      </body>
    </html>
  );
}
