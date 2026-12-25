import { cn } from "@repo/ui/utils";
import { Plus } from "lucide-react";
import Link from "next/link";
import { type ReactNode, Suspense } from "react";
import { sectionTitle } from "@/app/_landing/sections/feature-row";
import {
  ANDROID_APK_HREF,
  AppIcon,
  AppStoreBadge,
  container,
  GetTheApp,
  primaryButton,
  SectionLabel,
} from "@/app/_landing/site";
import { latestAndroidRelease } from "@/app/android/release";
import { latestAppStoreVersion } from "@/app/ios/release";

async function AppStoreVersion() {
  const version = await latestAppStoreVersion().catch(() => null);
  if (!version) return null;
  return (
    <p className="font-figure text-sm text-muted-foreground">
      Latest version {version}
    </p>
  );
}

async function AndroidVersion() {
  const release = await latestAndroidRelease().catch(() => null);
  if (!release) return null;
  return (
    <p className="font-figure text-sm text-muted-foreground">
      Latest version {release.version}
    </p>
  );
}

function PlatformStatus({
  available,
  children,
}: {
  available: boolean;
  children: ReactNode;
}) {
  return (
    <p className="eyebrow flex items-center gap-2.5">
      <span
        aria-hidden="true"
        className={cn(
          "size-2 rounded-full",
          available ? "bg-macro-carbs" : "bg-foreground/35",
        )}
      />
      {children}
    </p>
  );
}

const ANDROID_STEPS = [
  "Download the file on your Android phone.",
  "Open it. The first time, Android asks you to allow installs from your browser — allow it, then open the file again.",
  "Open Macros and create an account with your email.",
] as const;

export function Platforms() {
  return (
    <section aria-label="Platforms" className="pt-6 pb-10 sm:pt-10">
      <div className={cn(container, "grid gap-x-16 lg:grid-cols-2")}>
        <div
          id="android"
          className="reveal flex flex-col gap-6 border-t pt-8 pb-14 lg:pb-0"
        >
          <PlatformStatus available>Android · Available now</PlatformStatus>
          <div className="flex flex-col gap-2">
            <h2 className="text-4xl font-extrabold tracking-[-0.03em] sm:text-5xl">
              Install it today.
            </h2>
            <Suspense fallback={null}>
              <AndroidVersion />
            </Suspense>
          </div>
          <a href={ANDROID_APK_HREF} className={cn(primaryButton, "w-fit")}>
            Download for Android
          </a>
          <ol className="flex flex-col border-b">
            {ANDROID_STEPS.map((step, index) => (
              <li
                key={step}
                className="grid grid-cols-[2rem_minmax(0,1fr)] border-t py-4 text-[15px] leading-relaxed"
              >
                <span className="font-figure text-muted-foreground">
                  {index + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
          <p className="text-[15px] leading-relaxed text-muted-foreground">
            To update, download the newest version here and install it over the
            old one. Your log lives in your account, so nothing is lost.
          </p>
        </div>

        <div id="iphone" className="reveal flex flex-col gap-6 border-t pt-8">
          <PlatformStatus available>iPhone · Available now</PlatformStatus>
          <div className="flex flex-col gap-2">
            <h2 className="text-4xl font-extrabold tracking-[-0.03em] sm:text-5xl">
              On the App Store.
            </h2>
            <Suspense fallback={null}>
              <AppStoreVersion />
            </Suspense>
          </div>
          <AppStoreBadge className="w-fit" />
          <p className="max-w-lg text-[15px] leading-relaxed text-muted-foreground">
            Install it like any other app, then create an account with your
            email. Updates arrive through the App Store.
          </p>
        </div>
      </div>
    </section>
  );
}

const FAQ: ReadonlyArray<{ question: string; answer: ReactNode }> = [
  {
    question: "Is Macros free?",
    answer: "Yes. There’s no subscription, no premium tier and no advertising.",
  },
  {
    question: "Do I need an account?",
    answer:
      "Yes — an email address and a password. Your log is saved to your account, so it carries over to a new phone.",
  },
  {
    question: "Does it work offline?",
    answer:
      "Logging does: entries you make without a connection sync when you’re back online. Searching the catalogue and reading a label need a connection.",
  },
  {
    question: "Can I get my data out, or delete it?",
    answer: (
      <>
        Statistics export to CSV or JSON from the app, and deleting your account
        in Settings removes your data, photos included. The{" "}
        <Link href="/privacy">privacy policy</Link> has the details.
      </>
    ),
  },
  {
    question: "How do I update on iPhone?",
    answer:
      "The App Store installs new versions for you, or shows an Update button on Macros when one is ready.",
  },
  {
    question: "How do I update on Android?",
    answer:
      "Download the newest version from this page and install it over the old one. Every release is signed with the same key, so your phone accepts it as an update.",
  },
];

export function Faq() {
  return (
    <section id="faq" aria-labelledby="faq-title" className="py-14 sm:py-20">
      <div className={container}>
        <SectionLabel>Questions</SectionLabel>
        <div className="mt-12 grid gap-12 lg:mt-16 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-20">
          <h2 id="faq-title" className={cn(sectionTitle, "reveal max-w-md")}>
            Short answers.
          </h2>
          <div className="reveal border-b">
            {FAQ.map((item) => (
              <details key={item.question} className="group border-t">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-[17px] font-semibold tracking-tight [&::-webkit-details-marker]:hidden">
                  {item.question}
                  <Plus
                    aria-hidden="true"
                    className="size-5 flex-none text-muted-foreground transition-transform duration-300 group-open:rotate-45 motion-reduce:transition-none"
                    strokeWidth={2}
                  />
                </summary>
                <div className="max-w-xl pb-6 text-[15px] leading-relaxed text-muted-foreground [&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:decoration-border [&_a]:underline-offset-4">
                  {item.answer}
                </div>
              </details>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

export function ClosingCta({ id = "closing" }: { id?: string }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`}>
      <div
        className={cn(
          container,
          "flex flex-col items-center pt-28 pb-8 text-center sm:pt-36",
        )}
      >
        <AppIcon size={80} />
        <h2
          id={`${id}-title`}
          className="mt-8 max-w-4xl text-[clamp(2.75rem,8.6vw,5.75rem)] leading-[0.94] font-extrabold tracking-[-0.035em] text-balance"
        >
          <span className="block">Eat. Log. Weigh in.</span>{" "}
          <span className="block">Let the numbers settle.</span>
        </h2>
        <GetTheApp className="mt-9 justify-center" />
      </div>
    </section>
  );
}
