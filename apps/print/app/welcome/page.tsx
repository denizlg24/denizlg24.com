import type { Metadata } from "next";

import { currentViewer, requireSubject } from "@/lib/viewer";
import { NameForm } from "./name-form";

export const metadata: Metadata = { title: "Your name" };

export default async function WelcomePage({
  searchParams,
}: PageProps<"/welcome">) {
  await requireSubject("/welcome");
  const { next } = await searchParams;
  const viewer = await currentViewer();
  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-center gap-7 px-6 py-12">
      <h1 className="text-4xl leading-tight font-semibold tracking-tight">
        What should we call you?
      </h1>
      <p className="text-lg text-muted">
        The family sees this name next to what you print, so everyone knows
        whose pages are in the tray.
      </p>
      <NameForm
        name={viewer?.name ?? ""}
        next={typeof next === "string" ? next : "/"}
      />
    </main>
  );
}
