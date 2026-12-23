import { notFound } from "next/navigation";
import { gate } from "@/lib/auth";

/** An unknown path lands on the console's own not-found, inside the shell. */
export default async function Missing() {
  if ((await gate()).kind !== "ok") return null;
  notFound();
}
