import type { Metadata } from "next";
import Link from "next/link";

import { Contact, Legal } from "@/components/legal";

export const metadata: Metadata = {
  title: "Terms",
  description: "The terms for using this LaTeX editor.",
};

export default function Terms() {
  return (
    <Legal title="Terms" updated="28 December 2026">
      <p>
        These terms are between you and Deniz Lopes Güneş (
        <a href="https://denizlg24.com">denizlg24.com</a>), who builds and runs
        this editor. By using it you accept them. It is free, except for the
        credits you may choose to buy.
      </p>

      <h2>Your work is yours</h2>
      <p>
        You keep every right to what you write and upload. You allow it to be
        stored, typeset, backed up and shown to the people you share it with,
        and nothing more. Only upload what you have the right to use.
      </p>

      <h2>Sharing</h2>
      <p>
        Anyone who has a project’s link and an account can join it, as a reader
        or an editor depending on the link. Editors can change and delete its
        files. Turning a link off stops new people; remove those already in from
        the same place.
      </p>

      <h2>What is not allowed</h2>
      <ul>
        <li>Anything illegal, or that infringes somebody else’s rights.</li>
        <li>
          Trying to read other people’s projects, break out of typesetting, or
          use the server for anything but typesetting documents.
        </li>
        <li>Overloading it, or getting around its limits.</li>
      </ul>
      <p>
        A project or an account that does this can be blocked or removed. Tell{" "}
        <Contact /> about content that should not be here.
      </p>

      <h2>The assistant</h2>
      <p>
        Models make mistakes, and invent sources. Every edit waits for you to
        accept it, and what you accept is your responsibility. The same goes for
        completions. With your own key, the provider charges you and its terms
        apply.
      </p>

      <h2>Credits</h2>
      <ul>
        <li>
          Credits pay for answers from the models offered here. An answer uses
          what it cost, with a margin; your{" "}
          <Link href="/credits">credits page</Link> shows the use of each day.
          An answer you stop part way is still finished by the model, and uses
          what the whole of it cost. One that fails uses nothing.
        </li>
        <li>
          A pack is paid once. It does not expire, and cannot be passed on or
          exchanged for money.
        </li>
        <li>
          Packs are sold through Link, Stripe’s checkout. It is the seller on
          your receipt, handles tax, and helps with payments.
        </li>
        <li>
          Credits are digital content you can use at once, so you agree at
          checkout that the 14-day right of withdrawal ends when you start using
          them. A pack you have not used is refunded if you ask within 14 days.
          A refund takes back the credits it paid for.
        </li>
        <li>
          Prices and models can change. Credits you already have stay yours. If
          the editor shuts down, unused ones are refunded.
        </li>
      </ul>

      <h2>Templates</h2>
      <p>
        The formats follow what publishers ask for but are not made or approved
        by them. Check the current requirements before you submit.
      </p>

      <h2>No guarantee</h2>
      <p>
        The editor is offered as it is. It can be down, change or lose data, so
        keep your own copy of work that matters: “Download source” gives you all
        of it. As far as the law allows, there is no liability for losses from
        using it. Nothing here limits rights you have as a consumer, or
        liability for intent or gross negligence.
      </p>

      <h2>Ending, and the law</h2>
      <p>
        You can stop at any time and delete your projects. If the editor is ever
        shut down, there will be notice and time to download them, unless that
        is impossible. The law of Portugal applies, along with the protection
        consumers have where they live.
      </p>
      <p>
        When these terms change, so does the date at the top. The{" "}
        <Link href="/privacy">privacy policy</Link> says what is stored.
      </p>
    </Legal>
  );
}
