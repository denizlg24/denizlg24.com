"use client";

import { Button } from "@repo/ui/button";
import { ArrowUpRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

/** Comes back to the page that asked, its query included. */
export function SignInButton() {
  return (
    <Button
      size="sm"
      onClick={() => {
        const here = `${window.location.pathname}${window.location.search}`;
        window.location.assign(
          `/auth/login?returnTo=${encodeURIComponent(here)}`,
        );
      }}
    >
      Sign in
      <ArrowUpRight aria-hidden />
    </Button>
  );
}

export function ReloadButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      disabled={pending}
      onClick={() => start(() => router.refresh())}
    >
      Reload
    </Button>
  );
}
