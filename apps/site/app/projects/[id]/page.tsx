import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Caption } from "@/components/die/caption";
import { DieStage } from "@/components/die/stage";
import { Markdown } from "@/components/markdown";
import { Links, Section } from "@/components/section";
import { getContent } from "@/lib/content";
import { blockFacts } from "@/lib/die/facts";
import { getDie } from "@/lib/die/live";
import { projectStop } from "@/lib/die/stops";
import { splitTitle } from "@/lib/format";
import { pageMetadata } from "@/lib/metadata";

type Props = { params: Promise<{ id: string }> };

export async function generateStaticParams() {
  const { projects } = await getContent();
  return projects.map((project) => ({ id: project._id }));
}

async function find(params: Props["params"]) {
  const { id } = await params;
  const { projects } = await getContent();
  return projects.find((project) => project._id === id);
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const project = await find(params);
  if (!project) return { title: "Not found" };
  return pageMetadata({
    title: splitTitle(project.title).name,
    description: project.subtitle,
    path: `/projects/${project._id}`,
    type: "article",
  });
}

export default async function ProjectPage({ params }: Props) {
  const project = await find(params);
  if (!project) notFound();
  const { name, tagline } = splitTitle(project.title);

  const { blocks } = await getDie();
  const stop = projectStop(project._id, blocks);

  return (
    <article>
      {stop ? (
        <DieStage blocks={blocks} stops={[stop]}>
          <Caption
            heading="h1"
            title={name}
            facts={blockFacts(stop.lit, blocks)}
          >
            <p>{tagline ?? project.subtitle}</p>
          </Caption>
        </DieStage>
      ) : null}
      <div className={stop ? "page after-stage" : "page"}>
        {stop ? null : (
          <header>
            <Link className="back" href="/projects">
              Work
            </Link>
            <h1>{name}</h1>
            <p className="lede">{tagline ?? project.subtitle}</p>
          </header>
        )}
        {project.images.length > 0 ? (
          // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls sideways
          <ul className="shots" tabIndex={0} aria-label={`${name} screenshots`}>
            {project.images.map((image, index) => (
              <li key={image}>
                <Image
                  src={image}
                  alt={`${name}, screenshot ${index + 1}`}
                  width={1920}
                  height={1080}
                  sizes="(min-width: 1100px) 960px, 88vw"
                  priority={index === 0}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {tagline ? (
          <Section id="summary" title="Summary">
            <div className="prose-lg">
              <p>{project.subtitle}</p>
            </div>
          </Section>
        ) : null}
        <Section id="about" title="About">
          <Markdown content={project.markdown} />
        </Section>
        <Section id="stack" title="Stack">
          <p>{project.tags.join(", ")}</p>
        </Section>
        {project.links.length > 0 ? (
          <Section id="links" title="Links">
            <Links links={project.links} />
          </Section>
        ) : null}
      </div>
    </article>
  );
}
