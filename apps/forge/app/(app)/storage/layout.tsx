import type { Metadata } from "next";
import type { ReactNode } from "react";
import { StorageFrame } from "@/components/storage-frame";

export const metadata: Metadata = { title: "storage" };

export default function StorageLayout({ children }: { children: ReactNode }) {
  return <StorageFrame>{children}</StorageFrame>;
}
