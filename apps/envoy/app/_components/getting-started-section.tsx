import { CopyButton } from "@repo/ui/copy-button";

const STEPS = [
  {
    title: "Initialize the ledger",
    body: "Create the project, authenticate with GitHub, and choose the one passphrase that protects its local keyring.",
    command: "envy init",
  },
  {
    title: "Stage what changed",
    body: "Add one or many environment files, then inspect a structural diff where values remain redacted.",
    command: "envy add .env && envy diff --cached",
  },
  {
    title: "Commit and collaborate",
    body: "Push encrypted history, invite project members, and narrow individual files to explicit collaborators.",
    command: 'envy commit -m "configure api" && envy push',
  },
] as const;

export function GettingStartedSection() {
  return (
    <section
      id="workflow"
      className="grid gap-12 px-4 py-20 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] lg:gap-20 lg:px-14 lg:py-28"
    >
      <div className="lg:sticky lg:top-12 lg:self-start">
        <h2 className="max-w-lg text-balance text-4xl leading-none font-extrabold tracking-[-0.035em] sm:text-6xl">
          From plaintext to protected history.
        </h2>
        <p className="mt-6 max-w-md text-lg leading-7">
          Envoy keeps encryption machinery out of the way and preserves the
          muscle memory of a normal Git workflow.
        </p>
      </div>

      <ol className="border-t-2 border-foreground">
        {STEPS.map(({ body, command, title }, index) => (
          <li
            key={title}
            className="grid gap-x-8 gap-y-3 border-b-2 border-foreground py-8 sm:grid-cols-[3.5rem_minmax(0,1fr)]"
          >
            <span
              aria-hidden="true"
              className="text-5xl leading-none font-extrabold text-file"
            >
              {index + 1}
            </span>
            <div className="min-w-0">
              <h3 className="text-2xl leading-tight font-bold tracking-[-0.02em]">
                {title}
              </h3>
              <p className="mt-2 max-w-xl leading-7">{body}</p>
              <div className="mt-5 flex min-w-0 items-center gap-3 rounded-md bg-surface py-1 pr-1 pl-4 font-mono text-sm font-bold">
                <span className="text-key select-none">$</span>
                <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap [scrollbar-width:none]">
                  {command}
                </code>
                <CopyButton
                  value={command}
                  label={`Copy step ${index + 1}`}
                  className="size-11 hover:bg-muted"
                />
              </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
