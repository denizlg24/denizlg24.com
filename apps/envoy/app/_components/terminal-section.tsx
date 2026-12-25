import type { ReactNode } from "react";

function Command({
  children,
  output,
}: {
  children: ReactNode;
  output: ReactNode;
}) {
  return (
    <div className="min-w-0 border-white/20 px-4 py-9 not-last:border-b sm:px-8 lg:px-10 lg:py-12 lg:not-last:border-r lg:not-last:border-b-0 lg:first:pl-14 lg:last:pr-14">
      <p className="font-bold">
        <span className="text-[#ff9db5] select-none">$ </span>
        {children}
      </p>
      <div className="mt-3 text-[#c5ccf5]">{output}</div>
    </div>
  );
}

export function TerminalSection() {
  return (
    <section
      aria-label="Example session"
      className="grid bg-foreground font-mono text-sm leading-7 text-white lg:grid-cols-3"
    >
      <Command
        output={
          <>
            <p>Changes staged for commit</p>
            <p>
              <span className="text-white">new</span> .env
            </p>
            <p>
              <span className="text-white">mod</span> .env.production
            </p>
          </>
        }
      >
        envy status
      </Command>
      <Command
        output={
          <>
            <p>@@ .env.production @@</p>
            <p className="break-words text-[#ff9db5]">
              - DATABASE_URL=&lt;redacted:42&gt;
            </p>
            <p className="break-words text-white">
              + DATABASE_URL=&lt;redacted:58&gt;
            </p>
          </>
        }
      >
        envy diff --cached
      </Command>
      <Command
        output={
          <>
            <p>[4b7f8a1] 2 encrypted files committed</p>
            <p>keys stay local</p>
          </>
        }
      >
        envy commit -m &quot;rotate production db&quot;
      </Command>
    </section>
  );
}
