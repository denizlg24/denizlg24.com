import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Not found",
  robots: { index: false },
};

export default function NotFound() {
  return (
    <div className="page">
      <header>
        <h1>Nothing here</h1>
        <p className="lede">
          This page was moved or never existed. Try the{" "}
          <Link href="/">home page</Link>.
        </p>
      </header>
    </div>
  );
}
