import Image from "next/image";
import { Key } from "./key";
export function About() {
  return (
    <div className="prose-lg">
      <p>
        I am an <Key tone="violet">AI Engineer</Key> at{" "}
        <Image
          className="wordmark"
          src="/assets/pandora.webp"
          alt="Pandora"
          width={440}
          height={114}
          unoptimized
          priority
        />
        , where I architect <Key tone="magenta">agentic systems</Key> that
        automate and optimise internal workflows.
      </p>
      <p>
        I am also doing an MSc at DTU in Copenhagen, specialising in{" "}
        <Key tone="teal">chip design</Key> and{" "}
        <Key tone="blue">hardware/software co-design</Key>. At INESC TEC I
        worked on <Key tone="amber">GNN-guided CGRA mapping</Key>, first author
        at INForum 2026.
      </p>
      <p>
        Before that: a BSc at FEUP in Porto, Ocean Informatix, which I
        co-founded, handball in goal for Portugal’s U19s, and a season of
        American football in Germany.
      </p>
    </div>
  );
}
