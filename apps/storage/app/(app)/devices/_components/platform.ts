import type { SmbPlatform, SmbShare } from "@repo/schemas/cloud";
import {
  HardDrive,
  Laptop,
  type LucideIcon,
  Monitor,
  Smartphone,
  Terminal,
} from "lucide-react";

export interface PlatformInfo {
  value: SmbPlatform;
  label: string;
  /** Fills the suggested name: "Ana's Mac". */
  noun: string;
  icon: LucideIcon;
}

export const MAIN_PLATFORMS: PlatformInfo[] = [
  { icon: Laptop, label: "Mac", noun: "Mac", value: "mac" },
  {
    icon: Monitor,
    label: "Windows computer",
    noun: "computer",
    value: "windows",
  },
  { icon: Smartphone, label: "iPhone or iPad", noun: "iPhone", value: "ios" },
];

const OTHER_PLATFORM: PlatformInfo = {
  icon: HardDrive,
  label: "Another device",
  noun: "device",
  value: "other",
};

export const MORE_PLATFORMS: PlatformInfo[] = [
  {
    icon: Terminal,
    label: "Linux computer",
    noun: "computer",
    value: "linux",
  },
  OTHER_PLATFORM,
];

export function platformInfo(
  platform: SmbPlatform | null | undefined,
): PlatformInfo {
  return (
    [...MAIN_PLATFORMS, ...MORE_PLATFORMS].find(
      (entry) => entry.value === platform,
    ) ?? OTHER_PLATFORM
  );
}

// iPadOS Safari reports itself as a Mac; a touch-capable "Mac" is an iPad.
function isIpad(): boolean {
  return (
    /iPad/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  );
}

/** A guess from the browser, which the person can correct. */
export function detectPlatform(): SmbPlatform {
  const ua = navigator.userAgent;
  if (/iPhone|iPod/.test(ua) || isIpad()) return "ios";
  if (/Macintosh/.test(ua)) return "mac";
  if (/Windows/.test(ua)) return "windows";
  if (/Linux|X11/.test(ua) && !/Android/.test(ua)) return "linux";
  return "other";
}

export function suggestDeviceName(
  username: string,
  platform: SmbPlatform,
  taken: string[],
): string {
  const owner = username.slice(0, 1).toUpperCase() + username.slice(1);
  const noun =
    platform === "ios" && isIpad() ? "iPad" : platformInfo(platform).noun;
  const base = `${owner}'s ${noun}`;
  const used = new Set(taken.map((name) => name.toLowerCase()));
  let name = base;
  for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${base} ${n}`;
  return name;
}

/** What the app calls each drive; the share's own name is what the device shows. */
export const DRIVE_LABELS: Record<SmbShare["id"], string> = {
  personal: "My files",
  shared: "Family",
};

/** The same address with the sign-in name filled in, for a link Finder opens. */
export function signInUrl(smbUrl: string, principal: string): string {
  return smbUrl.replace(/^smb:\/\//, `smb://${encodeURIComponent(principal)}@`);
}
