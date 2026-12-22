import { ThemeProvider } from "@repo/cloud-ui/theme";
import { themeScript } from "@repo/cloud-ui/theme-script";
import { Toaster } from "@repo/ui/sonner";
import type { Metadata } from "next";
import { Calistoga, Geist, Geist_Mono } from "next/font/google";
import { AppearanceSync } from "@/components/settings/use-appearance";
import { appearanceScript } from "@/lib/console/appearance";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// The design system's figure and title face; `Stat` and record titles use it.
const calistoga = Calistoga({
  variable: "--font-calistoga",
  weight: "400",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: "deniz cloud", template: "%s — deniz cloud" },
  description: "self-hosted cloud admin",
  applicationName: "deniz cloud",
  robots: { index: false, follow: false },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${calistoga.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="flex min-h-full flex-col">
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <script dangerouslySetInnerHTML={{ __html: appearanceScript }} />
        <AppearanceSync />
        <ThemeProvider>{children}</ThemeProvider>
        <Toaster position="bottom-right" />
      </body>
    </html>
  );
}
