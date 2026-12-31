import Link from "next/link";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Privacy",
  description: "What Aznik stores when you visit or write, and your rights.",
  path: "/privacy",
});

export default function Privacy() {
  return (
    <article className="legal">
      <h1>Privacy</h1>
      <p>Last updated 31 December 2026</p>

      <h2>Who is responsible</h2>
      <p>
        Aznik is a project of Deniz Lopes Güneş, who is the data controller for
        this website. For anything about your data, use the{" "}
        <Link href="/contact?topic=other">contact form</Link>.
      </p>

      <h2>When you visit</h2>
      <p>
        The site has no analytics, no advertising and no tracking, and sets no
        cookies of its own. Like any web server, ours processes your IP address
        and browser details to deliver pages and keep the service secure. Server
        logs are deleted after 30 days. The legal basis is our legitimate
        interest in running a safe website.
      </p>
      <p>
        Cloudflare delivers the site and protects it from attacks. It may set a
        cookie that is strictly necessary for that.
      </p>

      <h2>When you write to us</h2>
      <p>
        We store your name, email address, company if you give one, what you are
        interested in and your message, with the time, your IP address and your
        browser details. We use them to answer you, to keep track of the
        conversation and to stop abuse. The legal basis is our legitimate
        interest in answering you, or steps you ask for before a contract.
      </p>
      <p>
        We keep messages for as long as the conversation or a resulting
        relationship needs them. Ask us to delete yours at any time.
      </p>

      <h2>Who else handles it</h2>
      <p>
        Messages are stored on our own server. These providers process them for
        us: Resend sends the emails, Slack and Apple deliver the notifications
        that tell us you wrote, and Cloudflare carries the traffic. They are
        based in the United States, so your data may be processed there. We do
        not sell your data or use it to train models.
      </p>

      <h2>Your rights</h2>
      <p>
        You can ask for a copy of your data, have it corrected or deleted, limit
        or object to its use, and receive it in a portable form. You can also
        complain to the data protection authority where you live.
      </p>

      <h2>Changes</h2>
      <p>
        If this policy changes, the new version appears here with a new date.
      </p>
    </article>
  );
}
