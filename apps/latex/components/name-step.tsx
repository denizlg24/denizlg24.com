import { redirect } from "next/navigation";
import { z } from "zod";

import { currentSubject, saveName } from "@/lib/viewer";

/** Shown once, before the first project: collaborators need something to read. */
export function NameStep({ returnTo }: { returnTo: string }) {
  async function save(form: FormData) {
    "use server";
    const subject = await currentSubject();
    const name = z.string().trim().min(1).max(40).safeParse(form.get("name"));
    if (subject && name.success) await saveName(subject, name.data);
    redirect(returnTo);
  }
  return (
    <main className="name-step">
      <form action={save}>
        <h1>
          <label htmlFor="name">What should co-authors call you?</label>
        </h1>
        <div className="row">
          <input
            id="name"
            name="name"
            className="field"
            autoComplete="name"
            required
            maxLength={40}
            // biome-ignore lint/a11y/noAutofocus: the page asks one question
            autoFocus
          />
          <button type="submit" className="button large">
            Continue
          </button>
        </div>
      </form>
    </main>
  );
}
