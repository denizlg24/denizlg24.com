import type { Metadata } from "next";
import Link from "next/link";

import { Contact, Legal } from "@/components/legal";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What this LaTeX editor stores, and who receives it.",
};

export default function Privacy() {
  return (
    <Legal title="Privacy" updated="28 December 2026">
      <p>
        This editor is built and run by one developer, Deniz Lopes Güneş (
        <a href="https://denizlg24.com">denizlg24.com</a>), in Portugal. It has
        no advertising, no analytics and no tracking, and nothing you write is
        sold.
      </p>

      <h2>What is stored</h2>
      <ul>
        <li>
          <strong>You.</strong> Your account id and the name you chose, which
          people you share a project with can see. Your email address and
          password belong to your account at{" "}
          <a href="https://auth.denizlg24.com">auth.denizlg24.com</a>, not to
          the editor.
        </li>
        <li>
          <strong>Your projects.</strong> Their files, figures and typeset
          pages, their history and who made each change, who is in them and the
          links that let people in.
        </li>
        <li>
          <strong>API keys you add.</strong> Encrypted. After you save one, only
          its last four characters are ever shown.
        </li>
        <li>
          <strong>Credits, if you buy them.</strong> Your balance, what you paid
          and when, how many answers you used each day and what they cost, and
          your customer number at Stripe.
        </li>
        <li>
          <strong>Request logs.</strong> Your IP address, your browser and the
          page asked for, kept for a short time to find faults and stop abuse.
        </li>
      </ul>
      <p>
        It runs on the developer’s own server, reached through Cloudflare, which
        sees the traffic. Projects are not end-to-end encrypted: whoever runs
        the server is able to read them, and does so only to fix a fault you
        report, to stop abuse, or when the law requires it.
      </p>

      <h2>On your device</h2>
      <p>
        Cookies keep you signed in; there are no others. The browser also keeps
        a copy of the projects you open, so you can write offline, and your
        settings. Clear this site’s data in the browser to remove them,
        especially on a computer you share.
      </p>

      <h2>Who else receives something</h2>
      <ul>
        <li>
          <strong>The assistant and completions, with your own key.</strong>{" "}
          Your messages, the parts of the project the assistant reads, and the
          text around your cursor when you pause go through Vercel AI Gateway to
          the model you picked, under your agreement with them.
        </li>
        <li>
          <strong>The assistant and completions, with credits.</strong> The same
          text goes through Vercel AI Gateway to Anthropic for the assistant and
          OpenAI for completions. They are not told who you are.
        </li>
        <li>
          <strong>With Ollama.</strong> Your browser talks to your own computer.
          The text does not pass through this server.
        </li>
        <li>
          <strong>Stripe</strong> sells the credits, through Link. It collects
          your email, billing address and card itself and keeps them under{" "}
          <a href="https://link.com/privacy">its own policy</a>. None of them
          reach this server, and Stripe gets only your account id from it.
        </li>
        <li>
          <strong>OpenAlex</strong> receives the words you search citations for,
          not who searched.
        </li>
        <li>
          <strong>Overleaf</strong> is asked for a template when you paste its
          link.
        </li>
        <li>
          <strong>Package servers</strong> are asked for LaTeX packages your
          document needs and the server does not have yet.
        </li>
      </ul>
      <p>
        Conversations are not stored here. Each of the two is off until you pick
        a model for it, and nothing is sent before that.
      </p>
      <p>
        Vercel, Cloudflare, Stripe and model providers may handle data outside
        the European Economic Area.
      </p>

      <h2>How long</h2>
      <p>
        Projects stay until their owner deletes them, which removes their files,
        history and pages at once. A key goes when you remove it. Records of
        payments are kept as long as tax law asks. Deleted data remains in
        backups until those are replaced.
      </p>

      <h2>Your rights</h2>
      <p>
        Your data is used to provide the editor you asked for, and to keep it
        secure. You can download any project as a ZIP. To get a copy of
        everything, correct it, have it deleted with your name, or object to its
        use, write to <Contact />; you will have an answer within a month. You
        can also complain to the Comissão Nacional de Proteção de Dados (
        <a href="https://www.cnpd.pt">cnpd.pt</a>).
      </p>
      <p>
        When this page changes, so does the date at the top. See also the{" "}
        <Link href="/terms">terms</Link>.
      </p>
    </Legal>
  );
}
