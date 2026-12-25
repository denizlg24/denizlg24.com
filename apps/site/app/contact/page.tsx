import { ContactForm } from "@/components/contact-form";
import { Links, Section } from "@/components/section";
import { pageMetadata } from "@/lib/metadata";
import { elsewhere } from "@/lib/profile";

export const metadata = pageMetadata({
  title: "Contact",
  description: "Write to Deniz Lopes Güneş.",
  path: "/contact",
});

export default function ContactPage() {
  return (
    <div className="page">
      <header>
        <h1>Contact</h1>
      </header>
      <Section id="write" title="Write to me">
        <ContactForm />
      </Section>
      <Section id="elsewhere" title="Elsewhere">
        <Links links={elsewhere} />
      </Section>
    </div>
  );
}
