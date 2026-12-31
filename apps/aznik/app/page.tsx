import type { Metadata } from "next";
import Link from "next/link";
import type { CSSProperties } from "react";
import { OneSecond } from "@/components/one-second";
import { TileStage } from "@/components/tile-stage";
import { RUNS, WEIGHT_READS } from "@/lib/facts";
import { SITE_DESCRIPTION, SITE_URL } from "@/lib/metadata";

export const metadata: Metadata = { alternates: { canonical: "/" } };

const organization = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${SITE_URL}/#organization`,
      name: "Aznik",
      url: SITE_URL,
      logo: `${SITE_URL}/apple-icon.png`,
      description: SITE_DESCRIPTION,
      founder: {
        "@type": "Person",
        name: "Deniz Lopes Güneş",
        url: "https://denizlg24.com",
      },
    },
    {
      "@type": "WebSite",
      name: "Aznik",
      url: SITE_URL,
      publisher: { "@id": `${SITE_URL}/#organization` },
    },
  ],
};

const widest = Math.max(...WEIGHT_READS.map((row) => row.value));
const fastest = Math.max(...RUNS.map((run) => run.rate));

export default function Home() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(organization) }}
      />
      <TileStage />

      <section className="wall">
        <h2>Past the memory wall</h2>
        <p className="lead">
          A language model reads nearly all its weights for every token. For one
          user at this speed, that is 136 trillion weights a second, more than
          eight flagship GPUs can read together. Near-memory compute keeps those
          reads on the chip.
        </p>
        <ol className="bars">
          {WEIGHT_READS.map((row) => (
            <li
              key={row.name}
              data-ours={row.ours}
              style={{ "--part": row.value / widest } as CSSProperties}
            >
              <span className="bar" />
              <b>{row.value} trillion</b>
              <span>
                {row.name}
                <small>
                  {"source" in row ? (
                    <a href={row.source}>{row.note}</a>
                  ) : (
                    `${row.note}. Design target`
                  )}
                </small>
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section className="speed">
        <div>
          <h2>Real-time reasoning for agents</h2>
          <p className="lead">
            Agentic workloads think in long chains, one token after another. At
            RW1’s target of 17,000 tokens per second, this page of Babbage takes
            one second.
          </p>
        </div>
        <OneSecond />
      </section>

      <section className="proof">
        <h2>Four models, one core, bit-exact</h2>
        <p className="lead">
          The RW0 prototype runs published open-weight models without a change
          to the hardware, dense and mixture-of-experts alike. Each one compiles
          straight from ONNX, and every token matches the software reference bit
          for bit.
        </p>
        <table>
          <thead>
            <tr>
              <th>Model</th>
              <th>Architecture</th>
              <th className="n">Answer</th>
              <th className="n">Tokens/s</th>
            </tr>
          </thead>
          <tbody>
            {RUNS.map((run) => (
              <tr
                key={run.model}
                style={{ "--part": run.rate / fastest } as CSSProperties}
              >
                <th scope="row">{run.model}</th>
                <td>{run.kind}</td>
                <td className="n">{run.answer} tokens</td>
                <td className="n rate">
                  {run.rate.toLocaleString("en-US")}
                  <span className="unit"> tokens/s</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="basis">
          Cycle-accurate simulation of the RW0 core at 100 MHz, single stream.
        </p>
      </section>

      <section className="name">
        <h2>
          Azulejo <i>+</i> İznik
        </h2>
        <p>
          Portugal and Turkey both cover their walls in painted tiles. Every
          tile has the same shape, and together they make any picture. Our
          silicon does that with models.
        </p>
        <Link className="action" href="/contact">
          Talk to us
        </Link>
      </section>
    </>
  );
}
