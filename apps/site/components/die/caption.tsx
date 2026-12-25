import type { ReactNode } from "react";

export function Caption({
  title,
  heading: Heading = "h2",
  children,
  facts,
}: {
  heading?: "h1" | "h2";
  title: ReactNode;
  children: ReactNode;
  facts?: { term: string; value: string }[];
}) {
  return (
    <section className="caption">
      <div>
        <Heading>{title}</Heading>
        {children}
      </div>
      {facts && facts.length > 0 ? (
        <dl>
          {facts.map(({ term, value }) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd className="num">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}
