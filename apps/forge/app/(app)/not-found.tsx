import { ConsolePage, EmptyLine } from "@repo/console/page";
import Link from "next/link";
import { CLOUD_URL } from "@/lib/env";

export default function NotFound() {
  return (
    <ConsolePage width="narrow">
      <EmptyLine
        label="Not found"
        action={
          <span className="flex gap-4 text-xs">
            <Link href="/" className="hover:text-accent-strong">
              Overview
            </Link>
            <a href={CLOUD_URL} className="hover:text-accent-strong">
              Resource console
            </a>
          </span>
        }
      />
    </ConsolePage>
  );
}
