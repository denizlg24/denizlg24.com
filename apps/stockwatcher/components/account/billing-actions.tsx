"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { mutate } from "swr";
import { awaitCredits } from "@/components/account/billing/client";
import { buttonVariants } from "@/components/ui/button";
import { type ArrivalNotice, arrivalNotice } from "@/lib/billing/arrival";

export type PackRow = {
  id: string;
  name: string;
  credits: string;
  price: string;
  per100: string;
};

/**
 * The packs on sale, each opening its own checkout page. A checkout that
 * completes, in the page or after a redirect, returns here with its session
 * id, and this waits for the webhook's credits before saying anything.
 */
export function BuyCredits({
  packs,
  returnedSession,
}: {
  packs: PackRow[];
  returnedSession: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [notice, setNotice] = useState<ArrivalNotice | null>(null);
  const handled = useRef(false);

  useEffect(() => {
    if (!returnedSession || handled.current) return;
    handled.current = true;
    router.replace(`${pathname}#buy`, { scroll: false });
    setNotice({ tone: "info", text: "Confirming your order…" });
    void awaitCredits(returnedSession).then((arrival) => {
      setNotice(arrivalNotice(arrival));
      router.refresh();
      void mutate("/api/billing/documents");
    });
  }, [returnedSession, pathname, router]);

  return (
    <>
      {notice ? (
        <p
          className={
            notice.tone === "error" ? "billing-error" : "account-notice"
          }
          role={notice.tone === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="data-table">
          <thead>
            <tr>
              <th>Pack</th>
              <th className="num">Credits</th>
              <th className="num">Price</th>
              <th className="num">Per 100 credits</th>
              <th aria-label="Buy" />
            </tr>
          </thead>
          <tbody>
            {packs.map((row) => (
              <tr key={row.id}>
                <td>{row.name}</td>
                <td className="num">{row.credits}</td>
                <td className="num">{row.price}</td>
                <td className="num">{row.per100}</td>
                <td className="num">
                  <Link
                    href={`/purchases/checkout?pack=${encodeURIComponent(row.id)}`}
                    prefetch={false}
                    className={buttonVariants({ size: "xs" })}
                  >
                    Buy
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
