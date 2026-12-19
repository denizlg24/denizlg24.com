"use client";

import { ConsolePage, ConsoleTitle, EmptyLine } from "@repo/console/page";
import { Button } from "@repo/ui/button";
import Link from "next/link";
import type { ReactNode } from "react";
import { homeOf, useAccount } from "./account-gate";

/** Managing other people's access needs more than a password. */
export function TwoFactorRequired() {
  return (
    <EmptyLine
      label="Turn on two-factor to manage apps and accounts."
      action={
        <Button asChild size="sm" variant="outline">
          <Link href="/security/two-factor">Set up two-factor</Link>
        </Button>
      }
    />
  );
}

/**
 * Pages only the service owner opens. Anyone else sees where they can go
 * instead; an owner without two-factor is sent to set it up.
 */
export function OwnerOnly({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const account = useAccount();
  if (account.superuser && account.twoFactorEnabled) return children;
  return (
    <ConsolePage>
      <ConsoleTitle title={title} />
      {account.superuser ? (
        <TwoFactorRequired />
      ) : (
        <EmptyLine
          label="Only the owner of deniz auth opens this page."
          action={
            <Button asChild size="sm" variant="outline">
              <Link href={homeOf(account)}>Go home</Link>
            </Button>
          }
        />
      )}
    </ConsolePage>
  );
}
