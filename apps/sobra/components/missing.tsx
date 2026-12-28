import Link from "next/link";

import { buttonClass } from "./button-class";

export function Missing() {
  return (
    <div className="mx-auto grid w-full max-w-sm justify-items-start gap-5">
      <h1 className="text-[26px] font-bold">That is no longer here</h1>
      <Link href="/" className={buttonClass()}>
        Overview
      </Link>
    </div>
  );
}
