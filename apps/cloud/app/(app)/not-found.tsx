import Link from "next/link";
import { ConsolePage } from "@/components/console/page";

export default function NotFound() {
  return (
    <ConsolePage className="gap-3">
      <h1 className="font-calistoga text-3xl text-accent-strong">Not found</h1>
      <Link
        href="/"
        className="w-fit text-xs text-muted-foreground hover:text-accent-strong"
      >
        Overview
      </Link>
    </ConsolePage>
  );
}
