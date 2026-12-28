import type { Metadata } from "next";
import Link from "next/link";

import { Arriving } from "@/components/credits/arriving";
import { NameStep } from "@/components/name-step";
import { sessionIdSchema } from "@/lib/billing/core";
import {
  balanceOf,
  type CreditEntry,
  listEntries,
} from "@/lib/billing/credits";
import { creditsOffered } from "@/lib/billing/meter";
import { listPacks } from "@/lib/billing/stripe";
import type { CreditKind } from "@/lib/billing/types";
import { creditCount, money } from "@/lib/billing/words";
import { requireViewer } from "@/lib/viewer";
import "../dashboard.css";
import "./credits.css";

export const metadata: Metadata = { title: "Credits" };

const KINDS: Record<CreditKind, string> = {
  purchase: "Bought",
  refund: "Refunded",
  assistant: "Assistant",
  completions: "Completions",
};
const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const arriving = sessionIdSchema.safeParse((await searchParams).checkout);
  const returnTo = arriving.success
    ? `/credits?checkout=${arriving.data}`
    : "/credits";
  const viewer = await requireViewer(returnTo);
  if (!viewer) return <NameStep returnTo={returnTo} />;
  return (
    <div className="dashboard credits">
      <header>
        <Link href="/">latex.denizlg24.com</Link>
        <Link className="quiet-button" href="/dashboard">
          Projects
        </Link>
      </header>
      <main>
        {creditsOffered() ? (
          <Account
            person={viewer.id}
            arriving={arriving.success ? arriving.data : null}
          />
        ) : (
          <>
            <h1>Credits</h1>
            <p className="note">
              Credits are not on sale. The assistant works with your own API
              key, or a model on your computer.
            </p>
          </>
        )}
      </main>
    </div>
  );
}

async function Account({
  person,
  arriving,
}: {
  person: string;
  arriving: string | null;
}) {
  const [balance, payments, use, packs] = await Promise.all([
    balanceOf(person),
    listEntries(person, ["purchase", "refund"], 50),
    listEntries(person, ["assistant", "completions"], 60),
    listPacks().catch((error: unknown) => {
      console.error("billing: the packs could not be read", error);
      return [];
    }),
  ]);
  return (
    <>
      <h1>{creditCount(balance)}</h1>
      <p>
        For the assistant and for completions, without a key of your own. An
        answer uses what it costs: a question to the assistant is usually a few
        credits, and a completion a small part of one.
      </p>
      {arriving && <Arriving session={arriving} />}

      <h2>Buy more</h2>
      {packs.length ? (
        <ul className="packs">
          {packs.map((pack) => (
            <li key={pack.id}>
              <strong>{creditCount(pack.credits)}</strong>
              <span>{money(pack.amount, pack.currency)}</span>
              {/* Not a Link: the checkout page has a security policy of its own. */}
              <a className="button" href={`/credits/checkout?pack=${pack.id}`}>
                Buy
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="problem">
          The prices did not load. Try again in a minute.
        </p>
      )}
      <p className="note">
        Paid once; credits do not expire. Tax for your country may be added at
        checkout. A pack you have not used can be refunded within 14 days: see
        the <Link href="/terms">terms</Link>.
      </p>

      {payments.length > 0 && <Entries title="Payments" entries={payments} />}
      {use.length > 0 && <Entries title="Use by day" entries={use} />}
    </>
  );
}

function Entries({
  title,
  entries,
}: {
  title: string;
  entries: CreditEntry[];
}) {
  return (
    <>
      <h2>{title}</h2>
      <table className="entries">
        <thead className="sr">
          <tr>
            <th scope="col">Day</th>
            <th scope="col">What</th>
            <th scope="col">Detail</th>
            <th scope="col">Credits</th>
          </tr>
        </thead>
        <tbody>
          {entries.map(({ id, at, kind, credits, details }) => (
            <tr key={id}>
              <td>{day.format(new Date(at))}</td>
              <td>{KINDS[kind]}</td>
              <td>
                {details.money !== undefined && details.currency
                  ? money(details.money, details.currency)
                  : details.answers &&
                    `${details.answers} ${details.answers === 1 ? "answer" : "answers"}`}
              </td>
              <td>
                {credits > 0 && "+"}
                {credits.toFixed(kind === "purchase" ? 0 : 2)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
