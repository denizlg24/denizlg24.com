export const revalidate = 15552000; // Revalidate every 6 months

import { Mail, MapPin, Phone } from "lucide-react";
import type { Metadata } from "next";
import { SimpleRedirect } from "@/components/simple/simple-redirect";
import { ContactForm } from "./components/contact-form";

export const metadata: Metadata = {
  title: {
    absolute: "Contact | Deniz Lopes Güneş",
  },
  description:
    "Get in touch with Deniz Lopes Güneş for collaborations, consulting, speaking, or general inquiries.",
  openGraph: {
    title: "Contact | Deniz Lopes Güneş",
    description:
      "Get in touch with Deniz Lopes Güneş for collaborations, consulting, speaking, or general inquiries.",
    url: "https://denizlg24.com/contact",
    siteName: "Deniz Lopes Güneş",
    type: "website",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: "Contact | Deniz Lopes Güneş",
    description:
      "Get in touch with Deniz Lopes Güneş for collaborations, consulting, speaking, or general inquiries.",
  },
};

const channels = [
  {
    label: "Email",
    value: "denizgunes@oceaninformatix.com",
    href: "mailto:denizgunes@oceaninformatix.com",
    icon: Mail,
  },
  {
    label: "Phone",
    value: "+351 926316228",
    href: "tel:+351926316228",
    icon: Phone,
  },
  {
    label: "Based in",
    value: "Copenhagen, Denmark",
    href: "https://maps.google.com/?q=Copenhagen,Denmark",
    icon: MapPin,
  },
];

export default async function Page() {
  return (
    <main className="look-simple:invisible">
      <SimpleRedirect to="/#contact" />
      <section className="mx-auto grid w-full max-w-6xl gap-14 px-4 pt-6 pb-10 md:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <div className="flex flex-col">
          <h1 className="font-calistoga text-4xl text-balance text-accent-strong sm:text-6xl">
            contact me.
          </h1>
          <p className="mt-5 max-w-md text-base leading-relaxed text-muted-foreground">
            Career opportunities, a project you want built, feedback on the
            site, or just to say hello. I read everything and usually answer
            within a couple of days.
          </p>
          <ul className="mt-10 flex flex-col divide-y divide-border border-y border-border">
            {channels.map((channel) => (
              <li key={channel.label}>
                <a
                  href={channel.href}
                  target="_blank"
                  rel="noopener"
                  className="group flex items-center gap-4 py-4"
                >
                  <channel.icon className="size-4 text-accent" aria-hidden />
                  <span className="flex min-w-0 flex-col">
                    <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                      {channel.label}
                    </span>
                    <span className="truncate text-accent-strong underline decoration-transparent underline-offset-4 transition-colors group-hover:decoration-accent">
                      {channel.value}
                    </span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </div>
        <ContactForm />
      </section>
    </main>
  );
}
