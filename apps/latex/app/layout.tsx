import type { Metadata, Viewport } from "next";

import { publicUrl } from "@/lib/config";
import "./globals.css";

export function generateMetadata(): Metadata {
  return {
    metadataBase: new URL(publicUrl()),
    title: { default: "LaTeX, written together", template: "%s · LaTeX" },
    description:
      "A LaTeX editor in your browser: write with others at the same time, typeset, and start from the format your paper needs.",
  };
}

export const viewport: Viewport = {
  themeColor: "#0d3b30",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-scroll-behavior="smooth">
      <body>{children}</body>
    </html>
  );
}
