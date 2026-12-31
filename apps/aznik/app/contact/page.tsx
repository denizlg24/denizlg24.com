import type { Metadata } from "next";
import { ContactForm } from "@/components/contact-form";
import { topicFrom } from "@/lib/topics";

export const metadata: Metadata = {
  title: "Contact",
  description: "Invest in Aznik, work with us, or ask for early access.",
};

export default async function Contact({ searchParams }: PageProps<"/contact">) {
  const { topic } = await searchParams;
  return (
    <section className="contact">
      <h1>Talk to us</h1>
      <ContactForm topic={topicFrom(topic)} />
    </section>
  );
}
