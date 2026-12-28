import type { Metadata } from "next";
import Link from "next/link";

import { Contact, Legal } from "@/components/legal";

export const metadata: Metadata = {
  title: "Terms",
  description: "The terms for using Sobra.",
};

export default function TermsPage() {
  return (
    <Legal title="Terms">
      <p>
        These terms are between you and Deniz Lopes Güneş (
        <a href="https://denizlg24.com">denizlg24.com</a>), who builds and runs
        Sobra. By using it you accept them. It is free, and by invitation.
      </p>

      <h2>Your account</h2>
      <p>
        Use your own, and keep your sign-in to yourself. Connect only bank
        accounts that belong to you.
      </p>

      <h2>Your bank</h2>
      <p>
        Sobra reads balances and payments through Enable Banking, with the
        permission you give at your bank. It cannot pay or move money. The
        permission ends after a time your bank sets, and you can end it sooner
        in Sobra or at the bank. Enable Banking has terms of its own, which you
        accept when you make your account there.
      </p>

      <h2>The figures</h2>
      <p>
        Balances and payments can arrive late, twice or not at all, and payments
        are sorted automatically, which can be wrong. Your bank’s own records
        are the ones that count. Sobra is not financial, tax or legal advice:
        check with your bank before a decision that depends on a figure.
      </p>

      <h2>Fair use</h2>
      <p>
        Do not try to reach other people’s data, get around the limits, or
        overload the service. Access can be ended for that.
      </p>

      <h2>No guarantee</h2>
      <p>
        Sobra is offered as it is. It can be down, change or lose data. As far
        as the law allows, there is no liability for losses from using it.
        Nothing here limits rights you have as a consumer, or liability for
        intent or gross negligence.
      </p>

      <h2>Ending, and the law</h2>
      <p>
        You can stop at any time, and have your data deleted by writing to{" "}
        <Contact />. If Sobra is ever shut down, there will be notice, unless
        that is impossible. The law of Portugal applies, along with the
        protection consumers have where they live.
      </p>
      <p>
        When these terms change, so does the date at the top. The{" "}
        <Link href="/privacy">privacy policy</Link> says what is stored.
      </p>
    </Legal>
  );
}
