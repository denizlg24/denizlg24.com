import type { SiteProject } from "@repo/schemas/site";
import Image from "next/image";
import Link from "next/link";
import { About } from "@/components/about";
import { Attention } from "@/components/attention";
import { Caption } from "@/components/die/caption";
import { Growth } from "@/components/die/growth";
import { DieStage } from "@/components/die/stage";
import { Key } from "@/components/key";
import { NextToken } from "@/components/next-token";
import { PostList } from "@/components/post-list";
import { Links, Section } from "@/components/section";
import { Timeline } from "@/components/timeline";
import { Waveform } from "@/components/waveform";
import { WorkList } from "@/components/work-list";
import { getContent } from "@/lib/content";
import type { DieStop } from "@/lib/die/engine";
import { blockFacts } from "@/lib/die/facts";
import type { PlacedBlock } from "@/lib/die/layout";
import { getDie } from "@/lib/die/live";
import {
  HOME_POSE,
  HOME_POSE_PORTRAIT,
  modelBlocks,
  PLAN_POSE,
  PLAN_POSE_PORTRAIT,
  projectStop,
} from "@/lib/die/stops";
import { splitTitle } from "@/lib/format";
import { getContributions } from "@/lib/github";
import { attentionLinks, tagCounts } from "@/lib/model";
import { elsewhere, FALLBACK_CV_URL } from "@/lib/profile";

const timelineSections = [
  ["work", "Experience"],
  ["education", "Education"],
  ["personal", "Sport"],
] as const;

/** Projects the camera visits, in order, by id. */
const VISITS = [
  "6b13c4eb225db381c6d4f2ea",
  "695f7aeb06e8928f825e5ffd",
  "69ea166d4941a23c99a4212e",
];

function visit(project: SiteProject, die: PlacedBlock[]) {
  const stop = projectStop(project._id, die);
  return stop && { project, stop };
}

/** Tags that name a kind of work, which "builds with" cannot end in. */
const NOT_TOOLS = new Set([
  "Fullstack",
  "Backend",
  "Frontend",
  "Self-Hosted",
  "DevOps",
  "Platform Engineering",
  "Monorepo",
  "CLI Tool",
  "Cryptography",
]);

export default async function Home() {
  const [{ projects, posts, timeline, cvUrl }, contributions, die] =
    await Promise.all([getContent(), getContributions(), getDie()]);
  const models = modelBlocks(die.blocks);
  const visits = VISITS.map((id) => projects.find(({ _id }) => _id === id))
    .map((project) => project && visit(project, die.blocks))
    .filter((entry) => entry !== null && entry !== undefined);
  const stops: DieStop[] = [
    { pose: HOME_POSE, portrait: HOME_POSE_PORTRAIT, lit: [] },
    { pose: PLAN_POSE, portrait: PLAN_POSE_PORTRAIT, lit: models },
    ...visits.map(({ stop }) => stop),
  ];
  const counts = [...tagCounts(projects)]
    .filter(([tag]) => !NOT_TOOLS.has(tag))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const links = [
    { label: "Résumé (PDF)", url: cvUrl ?? FALLBACK_CV_URL },
    ...elsewhere,
  ];

  return (
    <>
      <DieStage blocks={die.blocks} stops={stops} poster>
        <section className="caption hero">
          <h1>
            Deniz
            <br />
            Lopes
            <br />
            Güneş
          </h1>
          <p>
            <strong>AI Engineer</strong> at{" "}
            <Image
              className="wordmark"
              src="/assets/pandora.webp"
              alt="Pandora"
              width={440}
              height={114}
              unoptimized
              priority
            />
            . Based in <strong>Copenhagen</strong>. MSc student in Computer
            Science at DTU, specializing in{" "}
            <Key tone="teal">Digital Systems and AI</Key>.
          </p>
          <p className="hint">
            Drag to tilt the light
            <br />
            Scroll to descend
            <br />
            <Growth die={die} />
          </p>
        </section>
        <Caption
          title={
            <>
              Built around <span className="key-magenta">models</span>
            </>
          }
          facts={blockFacts(models, die.blocks).filter(
            ({ term }) => term !== "Beside it",
          )}
        >
          <p>
            The lit blocks run, serve or talk to language models: a{" "}
            <Key tone="violet">gateway</Key> in front of an open-weights model
            on my own GPU, an <Key tone="blue">MCP server</Key> over the whole
            system, <Key tone="teal">sandboxed coding agents</Key> and a voice
            assistant. The traces are their real dependencies.
          </p>
        </Caption>
        {visits.map(({ project, stop }) => {
          const { name } = splitTitle(project.title);
          return (
            <Caption
              key={project._id}
              title={<Link href={`/projects/${project._id}`}>{name}</Link>}
              facts={blockFacts(stop.lit, die.blocks)}
            >
              <p>{project.subtitle}</p>
            </Caption>
          );
        })}
      </DieStage>
      <div className="page after-stage">
        <Section id="about" title="About">
          <About />
        </Section>
        <Section id="next-token" title="Next token">
          <NextToken counts={counts} />
        </Section>
        <Section id="work" title="Work">
          <Attention links={attentionLinks(projects)}>
            <WorkList projects={projects} />
          </Attention>
        </Section>
        {timelineSections.map(([category, title]) => {
          const items = timeline.filter((item) => item.category === category);
          return items.length > 0 ? (
            <Section key={category} id={`${category}-timeline`} title={title}>
              <Timeline items={items} />
            </Section>
          ) : null;
        })}
        {contributions ? (
          <section className="section wide" aria-label="Commits">
            <Waveform days={contributions.days} total={contributions.total} />
          </section>
        ) : null}
        <Section id="writing" title="Writing">
          <PostList posts={posts.slice(0, 6)} />
        </Section>
        <Section id="elsewhere" title="Elsewhere">
          <Links links={links} />
        </Section>
      </div>
    </>
  );
}
