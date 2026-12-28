"use client";

import {
  type SobraBankAccess,
  sobraBankAccess,
  sobraBankAccessInput,
} from "@repo/schemas/sobra";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { read } from "@/lib/client/api";
import { keys } from "@/lib/client/keys";
import { type PushState, pushState, turnOnPush } from "@/lib/client/push";
import { useAccounts, useBankAccess } from "@/lib/client/queries";
import { BankPicker } from "./bank-picker";
import { buttonClass } from "./button-class";
import { Button, Failure, Field, Waiting } from "./ui";

const SIGN_IN = "https://enablebanking.com/sign-in/";
const APPLICATIONS = "https://enablebanking.com/cp/applications";

const STEPS = [
  "Make an Enable Banking account",
  "Wait to be let in",
  "Link your bank",
  "Show it to Sobra",
] as const;

/**
 * For people who find computers hard: one thing to do at a time, with the
 * words and buttons exactly as they are on the other pages.
 */
export function ConnectGuide() {
  const params = useSearchParams();
  const router = useRouter();
  const access = useBankAccess();
  const connections = useAccounts().data?.connections ?? [];
  const [started, setStarted] = useState(false);
  const [again, setAgain] = useState(false);
  if (!access.data) {
    return <Waiting error={access.error} retry={() => void access.refetch()} />;
  }
  const { step, email, owner } = access.data;
  const go = (to: "link" | "show") =>
    router.push(to === "show" ? "/connect?step=show" : "/connect");

  if (step === "none" && !started) {
    return <Start owner={owner} onStart={() => setStarted(true)} />;
  }
  if (step === "none" || (step === "waiting" && again)) {
    return (
      <MakeAccount
        owner={owner}
        email={email}
        onSent={() => setAgain(false)}
        onBack={() => (again ? setAgain(false) : setStarted(false))}
      />
    );
  }
  if (step === "waiting") {
    return (
      <LetIn owner={owner} email={email} onChange={() => setAgain(true)} />
    );
  }
  if (params.get("step") === "show") {
    return (
      <Step number={4} title="Show it to Sobra" onBack={() => go("link")}>
        <p>
          Choose the same bank once more. Its page opens again and asks you to
          say yes, this time for Sobra.
        </p>
        <BankPicker startCountry={connections.at(-1)?.country ?? null} />
      </Step>
    );
  }
  return <LinkBank email={email} owner={owner} onDone={() => go("show")} />;
}

function Step({
  number,
  title,
  onBack,
  children,
}: {
  number: number;
  title: string;
  onBack?: () => void;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Each step replaces the last: start reading at its top.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, []);
  return (
    <div className="flex max-w-2xl flex-col gap-6 text-[18px] leading-relaxed">
      <div>
        <p className="text-base text-muted">
          Step {number} of {STEPS.length}
        </p>
        <h1
          ref={heading}
          tabIndex={-1}
          className="text-[30px] leading-tight font-bold tracking-[-0.02em] outline-none"
        >
          {title}
        </h1>
      </div>
      {children}
      {onBack ? (
        <Button kind="quiet" className="self-start" onClick={onBack}>
          Back
        </Button>
      ) : null}
    </div>
  );
}

function Start({
  owner,
  onStart,
}: {
  owner: string | null;
  onStart: () => void;
}) {
  return (
    <div className="flex max-w-2xl flex-col gap-7 text-[18px] leading-relaxed">
      <div>
        <h1 className="text-[30px] leading-tight font-bold tracking-[-0.02em]">
          Connect your bank
        </h1>
        <p className="mt-2">
          You do this once. After that, your payments arrive by themselves, and
          every few months your bank asks you to say yes again.
        </p>
      </div>
      <section>
        <h2 className="text-[19px] font-bold">Have these with you</h2>
        <ul className="mt-1 list-disc pl-6">
          <li>Your email, so you can open a message</li>
          <li>
            What you use to get into your bank: its app on your phone, or your
            number and password
          </li>
        </ul>
      </section>
      <section>
        <h2 className="text-[19px] font-bold">Your money is safe</h2>
        <ul className="mt-1 list-disc pl-6">
          <li>Sobra can only look. It cannot move money</li>
          <li>
            You type your bank password on your bank’s own page. Sobra never
            sees it
          </li>
        </ul>
      </section>
      <section>
        <h2 className="text-[19px] font-bold">The four steps</h2>
        <ol className="mt-1 list-decimal pl-6">
          {STEPS.map((step, index) => (
            <li key={step}>
              {index === 1 && owner ? `Wait for ${owner} to let you in` : step}
            </li>
          ))}
        </ol>
      </section>
      <Button kind="primary" className="self-start text-lg" onClick={onStart}>
        Start
      </Button>
    </div>
  );
}

function MakeAccount({
  owner,
  email,
  onSent,
  onBack,
}: {
  owner: string | null;
  email: string | null;
  onSent: () => void;
  onBack: () => void;
}) {
  const client = useQueryClient();
  const [typed, setTyped] = useState(email ?? "");
  const [wrong, setWrong] = useState(false);
  const send = useMutation({
    mutationFn: (body: { email: string }) =>
      read("bank-access", sobraBankAccess, { method: "POST", body }),
    onSuccess: (next: SobraBankAccess) => {
      client.setQueryData(keys.bankAccess, next);
      onSent();
    },
    meta: { quiet: true },
  });
  return (
    <Step number={1} title={STEPS[0]} onBack={onBack}>
      <p>
        Enable Banking is the company that lets Sobra see your bank. The
        financial authority in Finland supervises it.
      </p>
      <Todo>
        <Do>
          Press this button. A new page opens.
          <Away href={SIGN_IN}>Open Enable Banking</Away>
        </Do>
        <Do>Type your email there and continue.</Do>
        <Do>
          Open your email and find the message from Enable Banking. Press the
          link in it.
          <Note>
            No message after five minutes? Look in the folder called Spam or
            Junk.
          </Note>
        </Do>
        <Do>
          When the page has this at the top, your account is ready:
          <Picture label="Enable Banking’s menu: API applications, User profile">
            <span className="rounded-full bg-black px-3 py-1 text-white">
              API applications
            </span>
            <span className="px-1">User profile</span>
          </Picture>
        </Do>
        <Do>
          Come back to this page and type the same email here.
          <form
            noValidate
            className="mt-3 flex flex-wrap items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const input = sobraBankAccessInput.safeParse({ email: typed });
              setWrong(!input.success);
              if (input.success) send.mutate(input.data);
            }}
          >
            <Field
              label="Email you used"
              className="flex-[1_1_260px] text-base"
              error={wrong ? "That is not a whole email address" : null}
            >
              <input
                className="control"
                type="email"
                autoComplete="email"
                value={typed}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setWrong(false);
                }}
              />
            </Field>
            <Button
              type="submit"
              kind="primary"
              className={wrong ? "self-center" : ""}
              disabled={send.isPending}
            >
              {owner ? `Send to ${owner}` : "Send"}
            </Button>
          </form>
          <Failure error={send.error} />
        </Do>
      </Todo>
    </Step>
  );
}

function LetIn({
  owner,
  email,
  onChange,
}: {
  owner: string | null;
  email: string | null;
  onChange: () => void;
}) {
  const [push, setPush] = useState<PushState | null>(null);
  useEffect(() => {
    pushState().then(setPush, () => setPush("unavailable"));
  }, []);
  const turnOn = useMutation({
    mutationFn: turnOnPush,
    onSuccess: setPush,
    meta: { quiet: true },
  });
  const who = owner ?? "The person who runs Sobra";
  return (
    <Step number={2} title={owner ? `Now it is ${owner}’s turn` : STEPS[1]}>
      <p>
        {who} has your email and needs to let you in. There is nothing for you
        to do now, and you can close this page.
      </p>
      {push === "on" ? (
        <p>This device will get an alert when it is your turn again.</p>
      ) : push === "off" ? (
        <div>
          <p>Do you want an alert on this device when it is your turn again?</p>
          <Button
            kind="primary"
            className="mt-3"
            disabled={turnOn.isPending}
            onClick={() => turnOn.mutate()}
          >
            Yes, alert me
          </Button>
          <Failure error={turnOn.error} />
        </div>
      ) : push ? (
        <p>Open this page again later to see if it is your turn.</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-5 border-t border-line pt-3 text-base">
        <p>
          Your email there: <strong>{email}</strong>
        </p>
        <Button kind="quiet" onClick={onChange}>
          Change it
        </Button>
      </div>
    </Step>
  );
}

function LinkBank({
  email,
  owner,
  onDone,
}: {
  email: string | null;
  owner: string | null;
  onDone: () => void;
}) {
  return (
    <Step number={3} title="Link your bank">
      <p>
        This happens at Enable Banking. Keep this page open, so you can look
        back at it.
      </p>
      <Todo>
        <Do>
          Press this button. A new page opens.
          <Away href={APPLICATIONS}>Open Enable Banking</Away>
          <Note>
            If it asks for your email, type {email ? <b>{email}</b> : "it"} and
            press the link in the message they send you, like the first time.
            Then press the button above again.
          </Note>
        </Do>
        <Do>
          Find the box with <b>Sobra</b> at the top.
          <Note>
            The whole family uses this box. Only press the buttons shown here.
          </Note>
        </Do>
        <Do>
          Press the button for linking accounts.
          <Picture label="A dark green button: Link accounts">
            <Green>Link accounts</Green>
          </Picture>
          <Note>It can also say “Activate by linking accounts”.</Note>
        </Do>
        <Do>
          Choose your country, then your bank, then <b>personal</b>. Press{" "}
          <b>Link</b>.
          <Picture label="Three lists, Portugal, Your bank and personal, then a dark green button: Link">
            <Choice>Portugal</Choice>
            <Choice>Your bank</Choice>
            <Choice>personal</Choice>
            <Green>Link</Green>
          </Picture>
        </Do>
        <Do>
          Press <b>Continue authentication</b>.
          <Picture label="A green button: Continue authentication">
            <span className="rounded-[4px] bg-[#6fa84f] px-4 py-2 font-medium text-black">
              Continue authentication
            </span>
          </Picture>
        </Do>
        <Do>
          Your bank’s own page opens. Sign in as you always do, and say yes. If
          it shows a list of accounts, choose all the ones you want in Sobra.
        </Do>
        <Do>When you are back at Enable Banking, return to this page.</Do>
      </Todo>
      <Button kind="primary" className="self-start text-lg" onClick={onDone}>
        I have linked my bank
      </Button>
      <section className="border-t border-line text-base">
        <h2 className="pt-5 pb-2 text-[19px] font-bold">If you get stuck</h2>
        <Help question="There is no box called Sobra">
          You may be signed in with another email.{" "}
          {email ? (
            <>
              It should be <b>{email}</b>.{" "}
            </>
          ) : null}
          If it is the right one, ask {owner ?? "whoever runs Sobra"} to check
          that they let you in.
        </Help>
        <Help question="My bank is not in the list">
          Check the country first. If it is still missing, this bank cannot be
          connected. You can add its payments by hand under Spending.
        </Help>
        <Help question="My bank showed an error">
          Wait a few minutes and start again from the button for linking
          accounts. Trying twice does no harm.
        </Help>
        <Help question="I closed a page by mistake">
          Nothing is lost. Start this step again from the top.
        </Help>
      </section>
    </Step>
  );
}

function Todo({ children }: { children: ReactNode }) {
  return <ol className="flex flex-col [counter-reset:todo]">{children}</ol>;
}

function Do({ children }: { children: ReactNode }) {
  return (
    <li className="relative border-t border-line py-4 pl-11 [counter-increment:todo] last:border-b before:absolute before:left-0 before:text-[22px] before:leading-[1.35] before:font-bold before:content-[counter(todo)]">
      {children}
    </li>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-base text-muted">{children}</p>;
}

function Away({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={`${buttonClass("secondary")} mt-3 flex! w-fit`}
    >
      {children}
      <span className="sr-only"> in a new page</span>
    </a>
  );
}

/** Drawn like the other site, in its own colours and always light. */
function Picture({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="img"
      aria-label={label}
      className="mt-3 flex w-fit max-w-full flex-wrap items-center gap-2 rounded-[6px] border border-before bg-[#f7f8fa] px-4 py-3 text-base text-[#212529] select-none"
    >
      {children}
    </div>
  );
}

function Green({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-[5px] bg-[#174f3a] px-4 py-1.5 text-white">
      {children}
    </span>
  );
}

function Choice({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-center gap-3 rounded-[5px] border border-[#ced4da] bg-white px-3 py-1.5">
      {children}
      <svg
        aria-hidden="true"
        width="12"
        height="12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <path d="M2 4l4 4 4-4" />
      </svg>
    </span>
  );
}

function Help({
  question,
  children,
}: {
  question: string;
  children: ReactNode;
}) {
  return (
    <details className="border-t border-line last:border-b">
      <summary className="min-h-12 py-3 font-semibold">{question}</summary>
      <p className="pb-4">{children}</p>
    </details>
  );
}
