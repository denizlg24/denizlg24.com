import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { buttonClass, Notice, PrinterDrawing } from "@/components/ui";
import { auth } from "@/lib/auth";
import { authAppUrl, publicUrl } from "@/lib/config";

export const metadata: Metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  access_denied: "Signing in was cancelled. Try again whenever you like.",
  unavailable: "We couldn’t reach the sign-in service. Try again in a minute.",
  state_mismatch: "That took a little too long. Try signing in again.",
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
  if (!error && (await auth.getSession().catch(() => null))) redirect(returnTo);

  const outside = error === "forbidden";
  const switchAccount = new URL("/logout", authAppUrl());
  switchAccount.searchParams.set("returnTo", `${publicUrl()}/sign-in`);

  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-center justify-items-start gap-7 px-6 py-12">
      <PrinterDrawing className="w-28" />
      <h1 className="text-4xl leading-tight font-semibold tracking-tight">
        {outside ? "This one is for the family" : "Print from anywhere"}
      </h1>
      <p className="text-lg text-muted">
        {outside
          ? "Your account isn’t on the family list yet. Ask Deniz for an invitation, then sign in again."
          : "Send a file from your phone or computer, and it comes out of the printer at home."}
      </p>
      {error && !outside ? (
        <Notice>
          {ERRORS[error] ?? "Something went wrong signing you in. Try again."}
        </Notice>
      ) : null}
      <a
        href={outside ? switchAccount.toString() : auth.loginUrl(returnTo)}
        className={buttonClass("primary")}
      >
        {outside ? "Use another account" : "Sign in"}
      </a>
    </main>
  );
}
