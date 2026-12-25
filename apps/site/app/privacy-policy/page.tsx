import Link from "next/link";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Privacy Policy",
  description: "How this site handles your information.",
  path: "/privacy-policy",
});

export default function Page() {
  return (
    <div className="page">
      <header>
        <h1>Privacy</h1>
      </header>
      <div className="section">
        <h2>December 2025</h2>
        <div className="article">
          <h2>Hey, Welcome!</h2>
          <p>
            Thanks for stopping by! This Privacy Policy is just here to let you
            know how things work around here. My website is mainly about
            showcasing my work, and I'm all about respecting your privacy.
          </p>

          <h2>What Information I Collect (Hint: Not Much)</h2>
          <p>
            Honestly, this is just a portfolio site, so I don't actively collect
            any personal information. There's no account creation, no tracking
            cookies, and definitely no sneaky data gathering.
          </p>

          <h3>Contact Info</h3>
          <p>
            If you reach out via email or the contact form, the info you provide
            is entirely up to you. I'll only use it to reply and have a
            conversation with you—no funny business. When you submit the contact
            form, I collect:
          </p>
          <ul>
            <li>Your name</li>
            <li>Your email address</li>
            <li>Your message</li>
            <li>A timestamp and ticket ID for reference</li>
          </ul>
          <p>That's it. Nothing more, nothing less.</p>

          <h2>How I Use the Info</h2>
          <p>Here's what I might do with any information I collect:</p>
          <ul>
            <li>Make sure the site is running smoothly</li>
            <li>Improve the website based on feedback you might share</li>
            <li>Respond to your questions or feedback</li>
            <li>Send you a confirmation email when you reach out</li>
          </ul>

          <h2>Sharing Your Info (Spoiler: I Don't)</h2>
          <p>
            I don't sell, trade, or rent your personal info. If you shared
            something sensitive by accident, feel free to reach out, and I'll
            help you remove it.
          </p>

          <h2>Security (The Internet Isn't Perfect)</h2>
          <p>
            I'll do my best to keep any info you share safe, but let's be
            real—no system is foolproof. While I'll take reasonable steps to
            protect your info, I can't promise 100% security.
          </p>

          <h2>Policy Updates (No Surprises)</h2>
          <p>
            This policy is current as of December 2025. If I make any changes,
            I'll update it here, so you're always in the loop. Feel free to
            check back occasionally, but don't worry—I'm not making any big
            changes without letting you know.
          </p>

          <h2>Got Questions?</h2>
          <p>
            If you have any questions, concerns, or just want to say hi, drop me
            an email at{" "}
            <a href="mailto:denizlgunes@oceaninformatix.com">
              denizlgunes@oceaninformatix.com
            </a>{" "}
            or use the <Link href="/contact">contact form</Link>. I'd love to
            hear from you!
          </p>
        </div>
      </div>
    </div>
  );
}
