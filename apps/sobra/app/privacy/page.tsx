import type { Metadata } from "next";
import Link from "next/link";

import { Contact, Legal } from "@/components/legal";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Sobra stores, and who receives it.",
};

export default function PrivacyPage() {
  return (
    <Legal title="Privacy">
      <p>
        Sobra is a family budgeting app for the web, iPhone and Android. One
        developer, Deniz Lopes Güneş (
        <a href="https://denizlg24.com">denizlg24.com</a>), builds and runs it
        in Portugal, for people they invite. It has no advertising, no analytics
        and no tracking, and nothing is sold.
      </p>

      <h2>What is stored</h2>
      <ul>
        <li>
          <strong>You.</strong> Your account id, the name you chose, and your
          currency, time zone and settings. Your password belongs to your
          account at <a href="https://auth.denizlg24.com">auth.denizlg24.com</a>
          , not to Sobra.
        </li>
        <li>
          <strong>Your bank accounts, if you connect them.</strong> The bank,
          the name and currency of each account, its balance, a code that
          recognises the account, and its payments: date, amount, who was paid
          and the text the bank gives. The permission to read them is stored
          encrypted.
        </li>
        <li>
          <strong>The email address you use at Enable Banking.</strong> The
          developer sees it, to give you access there.
        </li>
        <li>
          <strong>What you add.</strong> Payments, categories, budgets, bills
          and notes.
        </li>
        <li>
          <strong>Alerts.</strong> Their text, and an address for each phone or
          browser where you turned them on.
        </li>
        <li>
          <strong>Request logs.</strong> Your IP address, your browser and the
          page asked for, kept for a short time to find faults and stop abuse.
        </li>
      </ul>
      <p>
        Sobra can only read your bank accounts. It cannot move money, and it
        never sees the password of your bank.
      </p>

      <h2>Nearby shop alerts</h2>
      <p>
        If you turn these on, your phone uses background location to find shops.
        It sends a rounded map area and your IP address to the{" "}
        <a href="https://overpass-api.de">Overpass API</a> for{" "}
        <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>{" "}
        data. The phone matches names locally and saves nearby shops. Sobra
        receives requests for spending summaries without coordinates. Alerts can
        show purchase and budget amounts on your lock screen. Turn them off in
        Settings.
      </p>
      <h2>Who in the family sees what</h2>
      <p>
        Nobody in the app sees your payments, budgets or accounts, the developer
        included. The others see your name and how much you have left this
        month, which you can turn off in Settings, and the balance of any
        account you choose to share.
      </p>
      <p>
        The data is on the developer’s own server and is not end-to-end
        encrypted. Whoever runs the server is able to read it, and does so only
        to fix a fault you report, to stop abuse, or when the law requires it.
      </p>

      <h2>Who else receives something</h2>
      <ul>
        <li>
          <strong>Enable Banking</strong>, a licensed provider in Finland,
          connects your bank. You have your own account with them, under{" "}
          <a href="https://enablebanking.com/privacy/">their policy</a>. When
          you ask for an update, your IP address and browser go with the
          request, as banks require.
        </li>
        <li>
          <strong>Models that sort payments.</strong> The text and amount of a
          payment, and the names of your categories, go through Vercel AI
          Gateway to TypeSafe AI and Anthropic. When you press Find bills, so do
          the dates and amounts of payments that may repeat, your salary
          included. The text is what your bank or you wrote, so it can hold the
          name of a person you paid or who paid you. They are not told who you
          are.
        </li>
        <li>
          <strong>Apple, Google or your browser’s maker</strong> deliver alerts,
          with their text, if you turn them on.
        </li>
        <li>
          <strong>Cloudflare</strong> carries the traffic to the server.
        </li>
        <li>
          <strong>GitHub</strong> serves the Android app when you download it.
        </li>
      </ul>
      <p>Some of these handle data outside the European Economic Area.</p>

      <h2>On your device</h2>
      <p>
        Cookies keep you signed in on the web; there are no others. The phone
        apps keep your sign-in in the phone’s secure storage. Signing out
        removes it.
      </p>

      <h2>How long</h2>
      <p>
        Your data stays until you ask for it to be deleted. When you disconnect
        a bank, Sobra loses access to it and you choose whether the payments
        already read stay or go. Deleted data remains in backups until those are
        replaced.
      </p>

      <h2>Your rights</h2>
      <p>
        Your data is used to provide the app you asked for, and to keep it
        secure. To get a copy of it, correct it, have all of it deleted, or
        object to its use, write to <Contact />; you will have an answer within
        a month. You can also complain to the Comissão Nacional de Proteção de
        Dados (<a href="https://www.cnpd.pt">cnpd.pt</a>).
      </p>
      <p>
        When this page changes, so does the date at the top. See also the{" "}
        <Link href="/terms">terms</Link>.
      </p>
    </Legal>
  );
}
