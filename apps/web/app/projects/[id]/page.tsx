export const revalidate = 2592000; // Revalidate every 30 days

import { ArrowLeft, ArrowUpRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ImageZoomButton } from "@/components/image-zoom-button";
import { QuestBeacon } from "@/components/looks/game/game-layer";
import { MarkdownRenderer } from "@/components/markdown-renderer";
import { DocLinks, DocPage } from "@/components/simple/doc";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "@/components/ui/carousel";
import { getActiveProjects, getProjectById } from "@/lib/projects";
import { iconMap } from "@/lib/utils";

export async function generateStaticParams() {
  const projects = await getActiveProjects();

  return projects.map((project) => ({
    id: project._id.toString(),
  }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const project = await getProjectById(id);
  if (!project) {
    return {
      title: "Project Not Found",
      description: "The requested project does not exist.",
    };
  }
  return {
    title: {
      absolute: `${project.title} | Deniz Lopes Güneş`,
    },
    description: project.subtitle,
    openGraph: {
      title: `${project.title} | Deniz Lopes Güneş`,
      description: project.subtitle,
      url: `https://denizlg24.com/projects/${project._id}`,
      type: "article",
      locale: "en_US",
      siteName: "Deniz Lopes Güneş Portfolio",
    },
    twitter: {
      card: "summary_large_image",
      title: `${project.title} | Deniz Lopes Güneş`,
      description: project.subtitle,
    },
  };
}

export default async function ProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const project = await getProjectById(id);
  if (!project) {
    notFound();
  }
  const links = project.links.map((link) => ({
    label: link.label,
    url: link.url,
  }));

  return (
    <>
      <QuestBeacon path={`/projects/${id}`} />
      <main className="look-simple:hidden">
        <article className="mx-auto w-full max-w-6xl px-4 pt-4 pb-16 animate-in fade-in duration-500">
          <header className="border-b border-border pb-10">
            <Link
              href="/projects"
              className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground hover:text-accent-strong"
            >
              <ArrowLeft className="size-3.5" aria-hidden />
              projects
            </Link>
            <div className="mt-6 grid gap-8 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
              <div>
                <h1 className="font-calistoga text-4xl text-balance text-accent-strong sm:text-6xl md:text-7xl">
                  {project.title}
                </h1>
                <p className="mt-5 max-w-2xl text-base text-muted-foreground sm:text-lg">
                  {project.subtitle}
                </p>
              </div>
              {project.links.length > 0 ? (
                <ul className="flex flex-col gap-2 text-sm md:items-end">
                  {project.links.map((link) => {
                    const Icon = iconMap[link.icon];
                    return (
                      <li key={link.url}>
                        <a
                          href={link.url}
                          target="_blank"
                          rel="noopener"
                          className="group inline-flex items-center gap-2 font-medium text-accent-strong"
                        >
                          <Icon className="size-3.5" aria-hidden />
                          <span className="underline decoration-border underline-offset-4 group-hover:decoration-accent-strong">
                            {link.label}
                          </span>
                          <ArrowUpRight
                            className="size-3.5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                            aria-hidden
                          />
                        </a>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          </header>

          {project.images.length > 0 ? (
            <figure className="relative mt-10 overflow-hidden rounded-sm">
              <Carousel>
                <CarouselContent>
                  {project.images.map((image, index) => (
                    <CarouselItem key={image} className="relative">
                      <Image
                        src={image}
                        alt={`${project.title}, image ${index + 1}`}
                        width={1920}
                        height={1080}
                        priority={index === 0}
                        className="aspect-video h-auto w-full rounded-sm object-cover"
                      />
                      <ImageZoomButton src={image} alt={project.title} />
                    </CarouselItem>
                  ))}
                </CarouselContent>
                {project.images.length > 1 ? (
                  <>
                    <CarouselPrevious className="left-3" />
                    <CarouselNext className="right-3" />
                  </>
                ) : null}
              </Carousel>
              {project.images.length > 1 ? (
                <figcaption className="mt-2 text-right text-xs tabular-nums text-muted-foreground">
                  {project.images.length} images
                </figcaption>
              ) : null}
            </figure>
          ) : null}

          <div className="mt-14 grid gap-10 md:grid-cols-[12rem_minmax(0,1fr)]">
            <aside className="md:sticky md:top-28 md:self-start">
              <h2 className="flex items-center gap-3 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                Stack
                <span className="h-px flex-1 bg-border" />
              </h2>
              <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1.5 text-sm text-accent-strong md:flex-col">
                {project.tags.map((tag) => (
                  <li key={tag}>{tag}</li>
                ))}
              </ul>
            </aside>
            <div className="min-w-0 max-w-[72ch]">
              <MarkdownRenderer content={project.markdown} />
            </div>
          </div>
        </article>
      </main>

      <div className="hidden look-simple:block">
        <DocPage>
          <p className="text-sm">
            <Link href="/#projects">← Projects</Link>
          </p>
          <h1 className="mt-6 font-calistoga text-4xl text-accent-strong">
            {project.title}
          </h1>
          <p className="mt-3">{project.subtitle}</p>
          <p className="mt-3 text-xs text-muted-foreground">
            {project.tags.join(" · ")}
          </p>
          <DocLinks links={links} />
          <div className="mt-8 border-t border-border pt-6">
            <MarkdownRenderer content={project.markdown} />
          </div>
          {project.images.length > 0 ? (
            <div className="mt-8 flex flex-col gap-4 border-t border-border pt-6">
              {project.images.map((image, index) => (
                <Image
                  key={image}
                  src={image}
                  alt={`${project.title}, image ${index + 1}`}
                  width={1280}
                  height={720}
                  className="h-auto w-full rounded-sm border border-border"
                />
              ))}
            </div>
          ) : null}
        </DocPage>
      </div>
    </>
  );
}
