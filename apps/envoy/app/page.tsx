import { GitFork, KeyRound, ShieldCheck, Terminal } from "lucide-react";
import Link from "next/link";
import { ApiStatusComponent } from "./_components/api-status-component";
import { GettingStartedSection } from "./_components/getting-started-section";
import { HeroSection } from "./_components/hero-section";
import { NoiseStrip } from "./_components/noise-strip";
import { TerminalSection } from "./_components/terminal-section";

const FEATURES = [
  {
    eyebrow: "One passphrase",
    title: "A keyring, not a key pile.",
    copy: "Every managed file gets an independent key derived locally from one project passphrase.",
    icon: KeyRound,
  },
  {
    eyebrow: "Per-file access",
    title: "Share only what belongs.",
    copy: "Grant each collaborator access to the exact encrypted blobs they need. Owners stay in control.",
    icon: ShieldCheck,
  },
  {
    eyebrow: "Git semantics",
    title: "The workflow you know.",
    copy: "Stage, diff, commit, push, pull, and remove secrets with the same mental model as Git.",
    icon: Terminal,
  },
] as const;

const NAV_LINK =
  "hidden h-11 items-center px-3 font-medium underline-offset-4 hover:underline sm:inline-flex";

export default function Home() {
  return (
    <main className="overflow-hidden">
      <header className="flex h-18 items-center justify-between px-4 sm:px-8 lg:px-14">
        <Link
          href="/"
          className="text-[1.75rem] font-extrabold tracking-[-0.03em]"
        >
          envoy
        </Link>
        <nav
          aria-label="Primary navigation"
          className="-mr-3 flex items-center gap-1"
        >
          <Link href="#workflow" className={NAV_LINK}>
            Workflow
          </Link>
          <Link href="#status" className={NAV_LINK}>
            Status
          </Link>
          <Link
            href="https://github.com/denizlg24/denizlg24.com/tree/main/apps/envoy-cli"
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-11 items-center gap-2 px-3 font-medium underline-offset-4 hover:underline"
          >
            <GitFork className="size-4" />
            GitHub
          </Link>
        </nav>
      </header>

      <HeroSection />
      <TerminalSection />

      <section
        aria-label="Core capabilities"
        className="grid bg-file text-white md:grid-cols-3"
      >
        {FEATURES.map(({ copy, eyebrow, icon: Icon, title }) => (
          <article
            key={eyebrow}
            className="border-white/30 px-4 py-10 not-last:border-b sm:px-8 md:not-last:border-r md:not-last:border-b-0 lg:px-10 lg:py-16 lg:first:pl-14 lg:last:pr-14"
          >
            <p className="flex items-center gap-2 font-semibold">
              <Icon className="size-5" />
              {eyebrow}
            </p>
            <h2 className="mt-8 text-balance text-3xl leading-[1.02] font-extrabold tracking-[-0.03em] lg:mt-14 lg:text-[2.75rem]">
              {title}
            </h2>
            <p className="mt-4 max-w-sm text-lg leading-7">{copy}</p>
          </article>
        ))}
      </section>

      <GettingStartedSection />
      <ApiStatusComponent />
      <NoiseStrip />

      <footer className="flex flex-col gap-2 px-4 py-6 sm:flex-row sm:items-center sm:justify-between sm:px-8 lg:px-14">
        <p>Open source secret versioning by Deniz Lopes Güneş.</p>
        <div className="flex items-center gap-6">
          <Link
            href="https://crates.io/crates/envoy-cli"
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-11 items-center font-medium underline-offset-4 hover:underline"
          >
            crates.io
          </Link>
          <Link
            href="https://github.com/denizlg24/denizlg24.com/tree/main/apps/envoy-cli"
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-11 items-center font-medium underline-offset-4 hover:underline"
          >
            Source
          </Link>
        </div>
      </footer>
    </main>
  );
}
