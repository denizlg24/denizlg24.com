export const revalidate = 604800; // Revalidate every 30 days

import { Skeleton } from "@repo/ui/skeleton";
import { FileDown, Loader2Icon, Mail, MoveRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { FaGithub, FaInstagram, FaLinkedin } from "react-icons/fa6";
import { FadeInImage } from "@/components/fade-in-image";
import { FeaturedWork } from "@/components/home/featured-work";
import { HomeSection } from "@/components/home/home-section";
import { TimelineLedger } from "@/components/home/timeline-ledger";
import { InstagramGridClient } from "@/components/instagram-grid-client";
import { PixelHero } from "@/components/looks/pixel/pixel-hero";
import { SimpleHome } from "@/components/simple/simple-home";
import { StyledLink } from "@/components/styled-link";
import { Button } from "@/components/ui/button";
import { getCvUrl } from "@/lib/cv";

export const metadata: Metadata = {
  title: {
    absolute: "Home | Deniz Lopes Güneş",
  },
  description:
    "Hi, I'm Deniz, an AI Engineer at Pandora in Copenhagen and MSc student at DTU specialising in chip design and hardware/software co-design.",
  openGraph: {
    title: "Home | Deniz Lopes Güneş",
    description:
      "Hi, I'm Deniz, an AI Engineer at Pandora in Copenhagen and MSc student at DTU specialising in chip design and hardware/software co-design.",
    url: "https://denizlg24.com",
    type: "website",
    locale: "en_US",
    siteName: "Deniz Lopes Güneş Portfolio",
  },
  twitter: {
    card: "summary_large_image",
    title: "Home | Deniz Lopes Güneş",
    description:
      "Hi, I'm Deniz, an AI Engineer at Pandora in Copenhagen and MSc student at DTU specialising in chip design and hardware/software co-design.",
  },
};

export default async function Home() {
  const cvUrl = await getCvUrl();

  return (
    <>
      <main className="flex flex-col items-center justify-center look-simple:hidden">
        <div className="w-full -mt-26">
          <PixelHero />
        </div>
        <div className="w-full pb-8">
          <HomeSection
            id="about"
            label="About"
            title="AI engineer building agentic systems, studying the chips software runs on."
            className="pt-24"
          >
            <div className="grid gap-12 md:grid-cols-[minmax(0,1fr)_18rem]">
              <div className="flex max-w-[68ch] flex-col gap-5 text-base leading-relaxed">
                <p>
                  I&apos;m Deniz, an engineer from Portugal now based in
                  Copenhagen. I work as an{" "}
                  <strong>AI Engineer at Pandora</strong>, architecting agentic
                  systems that automate and optimise workflows at enterprise
                  scale with the latest AI tooling.
                </p>
                <p>
                  Alongside it I&apos;m doing my{" "}
                  <strong>
                    MSc in Computer Science and Engineering at DTU
                  </strong>
                  , specialising in chip design and hardware/software co-design.
                  It follows my BSc at FEUP and a research internship at INESC
                  TEC, where I built a GNN-guided partitioning method for
                  mapping dataflow graphs onto CGRAs and published it as first
                  author at INForum 2026.
                </p>
                <p>
                  Before that I spent two years as co-founder and sole engineer
                  of Ocean Informatix, building software for clients end to end,
                  and I still run my own self-hosted platform: a deployment
                  control plane, authentication, storage and an MCP layer for AI
                  agents, on a Raspberry Pi and my own servers.
                </p>
                <p>
                  Before software there was sport: handball for Portugal&apos;s
                  U19 team, which I represented{" "}
                  <StyledLink
                    type="anchor"
                    href="https://www.zerozero.pt/noticias/sub-20-carlos-martingo-chama-16-atletas-para-o-torneio-4-nacoes/569584"
                    target="_blank"
                  >
                    internationally
                  </StyledLink>
                  , then{" "}
                  <StyledLink
                    type="anchor"
                    href="https://www.zerozero.pt/noticias/-a-minha-cabeca-ficou-saturada-do-andebol-da-selecao-para-o-futebol-americano-/684576"
                    target="_blank"
                  >
                    American football
                  </StyledLink>{" "}
                  in Germany with the Schwäbisch Hall Unicorns. It taught me
                  discipline and how to stay calm under pressure.
                </p>
              </div>
              <div className="flex flex-col gap-4">
                <div className="group mx-auto flex aspect-[0.8] w-full max-w-xs flex-col md:mx-0 items-center justify-end overflow-hidden rounded-t-full border border-border bg-accent look-pixel:rounded-none">
                  <FadeInImage
                    src="/headshot-square.png"
                    alt="Deniz profile picture"
                    width={512}
                    height={512}
                    className="aspect-square h-auto w-full translate-y-2 object-cover drop-shadow-2xl transition-transform duration-300 group-hover:translate-y-0"
                  />
                </div>
                <div className="mx-auto flex w-full max-w-xs items-center justify-between gap-4 md:mx-0">
                  <Button variant="secondary" className="w-fit" asChild>
                    <a href={cvUrl} target="_blank" rel="noopener">
                      Resume <FileDown />
                    </a>
                  </Button>
                  {[
                    {
                      href: "https://www.linkedin.com/in/deniz-g%C3%BCnes-068509263/",
                      label: "LinkedIn",
                      icon: FaLinkedin,
                    },
                    {
                      href: "https://github.com/denizlg24",
                      label: "GitHub",
                      icon: FaGithub,
                    },
                    {
                      href: "https://www.instagram.com/denizlg24",
                      label: "Instagram",
                      icon: FaInstagram,
                    },
                    {
                      href: "mailto:denizlgunes@oceaninformatix.com",
                      label: "Email",
                      icon: Mail,
                    },
                  ].map((link) => (
                    <a
                      key={link.label}
                      href={link.href}
                      aria-label={link.label}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-accent transition-colors hover:text-foreground"
                    >
                      <link.icon className="size-5" />
                    </a>
                  ))}
                </div>
              </div>
            </div>
          </HomeSection>

          <HomeSection id="path" label="Path" className="mt-28">
            <Suspense fallback={<Skeleton className="h-[220px] w-full" />}>
              <TimelineLedger />
            </Suspense>
          </HomeSection>

          <HomeSection
            id="work"
            label="Selected work"
            className="mt-28"
            action={
              <Link
                href="/projects"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-strong hover:underline"
              >
                All projects <MoveRight className="size-3.5" aria-hidden />
              </Link>
            }
          >
            <Suspense
              fallback={
                <div className="flex h-[150px] items-center justify-center">
                  <Loader2Icon className="size-4 animate-spin" />
                </div>
              }
            >
              <FeaturedWork />
            </Suspense>
          </HomeSection>

          <HomeSection
            id="outside"
            label="Outside the computer"
            className="mt-28"
            action={
              <a
                href="https://www.instagram.com/denizlg24"
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-medium text-accent-strong hover:underline"
              >
                @denizlg24
              </a>
            }
          >
            <div className="grid auto-rows-[120px] grid-cols-4 gap-1 xs:gap-3 sm:auto-rows-[160px]">
              <InstagramGridClient count={7} />
            </div>
          </HomeSection>
        </div>
      </main>
      <div className="hidden look-simple:block">
        <SimpleHome cvUrl={cvUrl} />
      </div>
    </>
  );
}
