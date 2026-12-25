import { About } from "@/components/about";
import { PostList } from "@/components/post-list";
import { Links, Section } from "@/components/section";
import { Timeline } from "@/components/timeline";
import { WorkList } from "@/components/work-list";
import { getContent } from "@/lib/content";
import { elsewhere, FALLBACK_CV_URL } from "@/lib/profile";

const timelineSections = [
  ["work", "Experience"],
  ["education", "Education"],
  ["personal", "Sport"],
] as const;

export default async function Home() {
  const { projects, posts, timeline, cvUrl } = await getContent();
  const links = [
    { label: "Résumé (PDF)", url: cvUrl ?? FALLBACK_CV_URL },
    ...elsewhere,
  ];

  return (
    <div className="page">
      <header>
        <h1>Deniz Lopes Güneş</h1>
      </header>
      <Section id="about" title="About">
        <About />
      </Section>
      <Section id="work" title="Work">
        <WorkList projects={projects} />
      </Section>
      {timelineSections.map(([category, title]) => {
        const items = timeline.filter((item) => item.category === category);
        return items.length > 0 ? (
          <Section key={category} id={`${category}-timeline`} title={title}>
            <Timeline items={items} />
          </Section>
        ) : null;
      })}
      <Section id="writing" title="Writing">
        <PostList posts={posts.slice(0, 6)} />
      </Section>
      <Section id="elsewhere" title="Elsewhere">
        <Links links={links} />
      </Section>
    </div>
  );
}
