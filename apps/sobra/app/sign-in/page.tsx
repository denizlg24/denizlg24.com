import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AndroidDownload } from "@/components/android-download";
import { buttonClass } from "@/components/button-class";
import { LegalLinks } from "@/components/legal";
import { auth } from "@/lib/auth";
import { authAppUrl, practiceSignIn, publicUrl } from "@/lib/config";
import { PRACTICE_PEOPLE } from "@/lib/practice";
import { browserSubject } from "@/lib/session";

export const metadata: Metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  access_denied: "Signing in was cancelled",
  unavailable: "The sign-in service is not answering. Try again in a minute",
  state_mismatch: "That took too long. Sign in again",
};

function localPath(value: string | string[] | undefined): string {
  return typeof value === "string" && /^\/(?![/\\])/.test(value) ? value : "/";
}

export default async function SignInPage({
  searchParams,
}: PageProps<"/sign-in">) {
  const params = await searchParams;
  const error =
    typeof params.auth_error === "string" ? params.auth_error : null;
  const returnTo = localPath(params.returnTo);
  if (!error && (await browserSubject())) redirect(returnTo);

  const outside = error === "forbidden";
  const switchAccount = new URL("/logout", authAppUrl());
  switchAccount.searchParams.set("returnTo", `${publicUrl()}/sign-in`);

  return (
    <main className="wrap grid min-h-dvh content-center py-12">
      <div className="mx-auto grid w-full max-w-sm gap-7">
        <h1 className="text-[64px] leading-none font-semibold tracking-[-0.04em]">
          Sobra
        </h1>
        {outside ? (
          <p className="text-[17px] font-medium">
            Your account is not on the family list. Ask Deniz for an invitation
          </p>
        ) : error ? (
          <p role="alert" className="text-[17px] font-medium text-over">
            {ERRORS[error] ?? "Signing in did not work. Try again"}
          </p>
        ) : null}
        {practiceSignIn() ? (
          <nav aria-label="Practice sign-in">
            {PRACTICE_PEOPLE.map((person) => (
              <a
                key={person}
                href={`/practice?as=${person}`}
                className="flex min-h-[54px] items-center border-t border-line text-[17px] font-semibold last:border-b hover:bg-surface"
              >
                {person}
              </a>
            ))}
          </nav>
        ) : (
          <a
            href={outside ? switchAccount.toString() : auth.loginUrl(returnTo)}
            className={buttonClass("primary")}
          >
            {outside ? "Use another account" : "Sign in"}
          </a>
        )}
        <Suspense>
          <AndroidDownload />
        </Suspense>
        <LegalLinks />
      </div>
    </main>
  );
}
