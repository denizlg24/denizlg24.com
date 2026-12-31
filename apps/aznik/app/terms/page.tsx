import Link from "next/link";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Terms",
  description: "The terms for using the Aznik website.",
  path: "/terms",
});

export default function Terms() {
  return (
    <article className="legal">
      <h1>Terms</h1>
      <p>Last updated 31 December 2026</p>

      <h2>This website</h2>
      <p>
        Aznik is a project of Deniz Lopes Güneş. By using this website you
        accept these terms. If you do not, please do not use it.
      </p>

      <h2>Products in development</h2>
      <p>
        RW1 and RW0 are not on sale. RW1 figures are design targets. RW0 figures
        come from cycle-accurate simulation, not from measurements on hardware.
        Pictures of chips and boards are concept renders. Specifications,
        performance and plans can change, and a product may never be released.
      </p>

      <h2>No offer or advice</h2>
      <p>
        Nothing here is an offer to sell, or a request to buy, shares or any
        other investment, and nothing here is financial advice. Statements about
        the future are expectations, not promises. Any investment would be made
        only through separate written agreements.
      </p>

      <h2>Our work and names</h2>
      <p>
        The text, renders, design and the Aznik name belong to us unless stated
        otherwise. You may link to the site and quote it with credit. The site
        grants no licence to our technology, patents, designs or trademarks. The
        original tile photographs are in the public domain under CC0.
      </p>
      <p>
        Llama is a trademark of Meta and NVIDIA is a trademark of NVIDIA
        Corporation. We name them, and the open models we run, only to describe
        our work. None of their owners sponsors or endorses Aznik.
      </p>

      <h2>What you send us</h2>
      <p>
        Please do not send confidential information through the contact form. A
        message creates no duty of confidentiality and no partnership. How we
        handle personal data is in the{" "}
        <Link href="/privacy">privacy policy</Link>.
      </p>

      <h2>Availability and liability</h2>
      <p>
        The website is provided as it is. We do not promise that it is complete,
        free of errors or always available, and as far as the law allows we are
        not liable for loss that comes from relying on it. Nothing here limits
        liability that cannot be limited by law, or rights you have as a
        consumer where you live.
      </p>

      <h2>Changes</h2>
      <p>
        If these terms change, the new version appears here with a new date.
        Questions are welcome through the{" "}
        <Link href="/contact">contact form</Link>.
      </p>
    </article>
  );
}
