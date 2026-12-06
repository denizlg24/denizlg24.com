"use client";
import { Mail } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";
import { FaGithub, FaInstagram, FaLinkedin } from "react-icons/fa6";
import CurrentYear from "./current-year";
import { SimplifiedToggle } from "./look/look-controls";
import { ChristmasLights } from "./looks/pixel/christmas-lights";

export const Footer = () => {
  const pathname = usePathname();
  if (pathname.includes("admin") || pathname.includes("pdf-preview")) {
    return null;
  }
  return (
    <footer className="relative mt-12 w-full py-8">
      <ChristmasLights
        className="absolute inset-x-0 -top-px look-simple:hidden"
        count={40}
        sag={6}
      />
      <div className="w-full mx-auto max-w-5xl flex xs:flex-row flex-col items-center justify-between gap-2 px-4 text-foreground fo">
        <div className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm">
            &copy;{" "}
            <Suspense fallback={<>....</>}>
              <CurrentYear />
            </Suspense>{" "}
            denizlg24.com
          </p>
          <div className="w-px h-4 bg-foreground" />
          <Link
            href="/privacy-policy"
            className="text-sm font-medium hover:text-accent hover:font-bold transition-all"
          >
            privacy?
          </Link>
          <div className="w-px h-4 bg-foreground" />
          <SimplifiedToggle />
        </div>
        <div className="w-full max-w-[150px] gap-2 flex flex-row justify-evenly items-center">
          <a
            href="https://www.linkedin.com/in/deniz-g%C3%BCnes-068509263/"
            className="text-accent hover:text-foreground transition-colors"
            target="_blank"
            rel="noopener noreferrer"
          >
            <FaLinkedin className="w-5 h-5" />
          </a>
          <a
            href="https://github.com/denizlg24"
            className="text-accent hover:text-foreground transition-colors"
            target="_blank"
            rel="noopener noreferrer"
          >
            <FaGithub className="w-5 h-5" />
          </a>
          <a
            href="https://www.instagram.com/denizlg24"
            className="text-accent hover:text-foreground transition-colors"
            target="_blank"
            rel="noopener noreferrer"
          >
            <FaInstagram className="w-5 h-5" />
          </a>
          <a
            href="mailto:denizlgunes@oceaninformatix.com"
            className="text-accent hover:text-foreground transition-colors"
            target="_blank"
            rel="noopener noreferrer"
          >
            <Mail className="w-5 h-5" />
          </a>
        </div>
      </div>
    </footer>
  );
};
