import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { container, primaryButton, secondaryButton } from "@/app/_landing/site";
import { SiteShell } from "@/app/_landing/site-shell";

export default function NotFound() {
  return (
    <SiteShell>
      <section
        aria-labelledby="not-found-title"
        className={cn(container, "pt-20 pb-28 sm:pt-28 sm:pb-36")}
      >
        <p className="eyebrow">404</p>
        <h1
          id="not-found-title"
          className="mt-6 max-w-3xl text-[clamp(2.75rem,8.6vw,5.75rem)] leading-[0.94] font-extrabold tracking-[-0.035em] text-balance"
        >
          Nothing logged here.
        </h1>
        <p className="mt-6 max-w-xl text-xl font-medium">
          That page doesn’t exist, or it moved.
        </p>
        <div className="mt-10 flex flex-wrap gap-3">
          <Link href="/" className={primaryButton}>
            Go to the overview
          </Link>
          <Link href="/download" className={secondaryButton}>
            Get Macros
          </Link>
        </div>
      </section>
    </SiteShell>
  );
}
