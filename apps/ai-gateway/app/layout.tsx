import { TooltipProvider } from "@repo/ui/tooltip";
import type { Metadata, Viewport } from "next";
import { Calistoga, Geist, Geist_Mono } from "next/font/google";
import type { ReactNode } from "react";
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

export const metadata: Metadata = {
  title: { default: "ai gateway", template: "%s — ai gateway" },
  applicationName: "ai gateway",
  robots: { index: false, follow: false },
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

const theme = `try{var t=localStorage.getItem('deniz-ai-gateway-theme');document.documentElement.classList.toggle('dark',t==='dark'||(!t&&matchMedia('(prefers-color-scheme:dark)').matches))}catch{}`;

export default function RootLayout({ children }: { children: ReactNode }) {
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
