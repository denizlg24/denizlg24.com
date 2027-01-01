"use client";

import type { SobraFamily } from "@repo/schemas/sobra";
import Link from "next/link";

import { longDate } from "@/lib/client/dates";
import { against, euros, forecastLine, isOver } from "@/lib/client/money";
import { useFamily } from "@/lib/client/queries";
import { Figures } from "./figures";
import { Meter } from "./meter";
import { SectionHead, Waiting } from "./ui";

export function Family() {
  const { data, error, refetch } = useFamily();
  if (!data) return <Waiting error={error} retry={() => void refetch()} />;
  const sharing = data.people.filter((person) => person.accounts.length > 0);
  return (
    <div className="flex flex-col gap-x-14 gap-y-10 lg:flex-row">
      <h1 className="sr-only">Family</h1>
      <section className="lg:flex-[1.7]">
        <SectionHead title="Left this month">
          <Link
            href="/settings"
            className="text-sm font-medium underline decoration-before underline-offset-[3px] hover:decoration-ink"
          >
            What you share
          </Link>
        </SectionHead>
        <ul>
          {data.people.map((person) => (
            <Person key={person.subject} person={person} />
          ))}
        </ul>
      </section>
      <section className="lg:flex-1">
        <SectionHead title="Shared balances">
          <Link
            href="/accounts"
            className="text-sm font-medium underline decoration-before underline-offset-[3px] hover:decoration-ink"
          >
            Share one of yours
          </Link>
        </SectionHead>
        {sharing.length === 0 ? (
          <p className="border-t border-line py-3 text-muted">
            Nobody shares a balance yet
          </p>
        ) : (
          <table className="w-full border-separate border-spacing-0">
            <thead className="sr-only">
              <tr>
                <th scope="col">Account</th>
                <th scope="col">Person</th>
                <th scope="col">Balance</th>
              </tr>
            </thead>
            <tbody>
              {sharing.flatMap((person) =>
                person.accounts.map((account, index) => (
                  <tr key={`${person.subject}${account.name}${index}`}>
                    <th
                      scope="row"
                      className="border-t border-line py-3 pr-3 text-left font-semibold"
                    >
                      {account.name}
                      <span className="block text-sm font-normal text-muted sm:hidden">
                        {person.me ? "You" : person.name}
                      </span>
                    </th>
                    <td className="border-t border-line text-muted max-sm:hidden">
                      {person.me ? "You" : person.name}
                    </td>
                    <td className="border-t border-line text-right font-semibold">
                      <Figures>
                        {account.balanceMinor === null
                          ? "–"
                          : euros(account.balanceMinor, account.currency, {
                              cents: true,
                            })}
                      </Figures>
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function Person({ person }: { person: SobraFamily["people"][number] }) {
  const { budget, currency } = person;
  const name = (
    <h3 className="text-[22px] font-semibold tracking-[-0.015em]">
      {person.name}
      {person.me ? (
        <span className="ml-2 text-[15px] font-normal text-muted">You</span>
      ) : null}
    </h3>
  );
  if (!budget) {
    return (
      <li className="flex items-baseline justify-between gap-4 border-t border-line py-4 last:border-b">
        {name}
        {person.me ? (
          <Link
            href="/budgets"
            className="font-medium underline decoration-before underline-offset-[3px] hover:decoration-ink"
          >
            Add a budget
          </Link>
        ) : (
          <span className="text-muted">No budget shared</span>
        )}
      </li>
    );
  }
  const over = isOver(budget.leftMinor);
  const forecast = against(
    budget.forecastMinor,
    budget.availableMinor,
    currency,
  );
  return (
    <li className="border-t border-line pt-4 pb-5 last:border-b">
      <div className="mb-3 flex items-baseline justify-between gap-4">
        {name}
        <p
          className={`shrink-0 text-[28px] leading-none font-semibold tracking-[-0.03em] md:text-[34px] ${over ? "text-over" : ""}`}
        >
          {euros(Math.abs(budget.leftMinor), currency)}
          <span className="ml-1.5 text-base font-medium tracking-normal">
            {over ? "over" : "left"}
          </span>
        </p>
      </div>
      <Meter
        spentMinor={budget.spentMinor}
        availableMinor={budget.availableMinor}
        thick
      />
      <p className="mt-2.5 flex flex-wrap justify-between gap-x-6 gap-y-0.5 text-[15px]">
        <span>
          {euros(budget.spentMinor, currency)} spent of{" "}
          {euros(budget.availableMinor, currency)}
          <span className="text-muted">
            {" "}
            · before upcoming bills · until {longDate(budget.endsOn)}
          </span>
        </span>
        <span className={forecast.over ? "text-over" : "text-muted"}>
          {forecastLine(forecast.text)}
        </span>
      </p>
    </li>
  );
}
