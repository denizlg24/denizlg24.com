import { ConsolePage, EmptyLine } from "@repo/console/page";
import Link from "next/link";

export default function AdminNotFound() {
  return (
    <ConsolePage>
      <EmptyLine
        label="Not found"
        action={
          <Link
            href="/admin"
            className="text-xs text-muted-foreground hover:text-accent-strong"
          >
            Overview
          </Link>
        }
      />
    </ConsolePage>
  );
}
