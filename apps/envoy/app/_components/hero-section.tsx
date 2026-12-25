import { Button } from "@repo/ui/button";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { fetchLatestRelease } from "@/lib/github";
import { CommandText } from "./command-text";
import { KeySheet } from "./key-sheet";

export async function HeroSection() {
  const latestVersion = await fetchLatestRelease("denizlg24", "envoy");

  return (
    <section>
      <KeySheet />
      <div className="grid gap-x-16 gap-y-8 px-4 pt-8 pb-16 sm:px-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:px-14 lg:pt-10">
        <div>
          <h1 className="text-balance text-[clamp(2.75rem,6.1vw,6.5rem)] leading-[0.95] font-extrabold tracking-[-0.04em]">
            Your .env, with a history.
          </h1>
          <p className="mt-6 max-w-xl leading-7">
            Two sheets of noise, and a sample secret. Neither says anything on
            its own. Slide the key over the file and it reads. That is a picture
            of the idea: your real files are encrypted with XChaCha20-Poly1305,
            on your machine, before anything is sent.
          </p>
        </div>

        <div className="min-w-0 lg:pt-2">
          <p className="max-w-xl text-lg leading-7 font-medium">
            Envoy gives environment files the workflow they were missing:
            encrypted staging, redacted diffs, atomic commits, and precise team
            access.
          </p>
          <div className="mt-6">
            <CommandText />
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3">
            <Button asChild className="h-11 px-5 text-base font-semibold">
              <Link
                href="https://github.com/denizlg24/denizlg24.com/tree/main/apps/envoy-cli#readme"
                target="_blank"
                rel="noreferrer"
              >
                Read the docs
                <ArrowUpRight />
              </Link>
            </Button>
            <span>
              {latestVersion ? `${latestVersion} available` : "Open source"}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
