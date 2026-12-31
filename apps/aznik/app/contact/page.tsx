import { ContactForm } from "@/components/contact-form";
import { pageMetadata } from "@/lib/metadata";
import { topicFrom } from "@/lib/topics";

export const metadata = pageMetadata({
  title: "Contact",
  description:
    "Invest in Aznik, collaborate with us, or ask for early access to RW1.",
  path: "/contact",
  image: "/contact/opengraph-image.jpg",
});

export default async function Contact({ searchParams }: PageProps<"/contact">) {
  const { topic } = await searchParams;
  return (
    <section className="contact">
      <h1>Talk to us</h1>
      <ContactForm topic={topicFrom(topic)} />
    </section>
  );
}
