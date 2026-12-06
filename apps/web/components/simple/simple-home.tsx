import Link from "next/link";
import CurrentAge from "@/components/current-age";
import { getActiveBlogs } from "@/lib/blog";
import { getActiveProjects } from "@/lib/projects";
import { getTimelineItemsByCategory } from "@/lib/timeline";
import { DocLinks, DocPage, DocRow, DocRows, DocSection } from "./doc";

const timelineSections = [
  ["work", "Experience"],
  ["education", "Education"],
  ["personal", "Personal"],
] as const;

const elsewhere = [
  { label: "GitHub", url: "https://github.com/denizlg24" },
  {
    label: "LinkedIn",
    url: "https://www.linkedin.com/in/deniz-g%C3%BCnes-068509263/",
  },
  { label: "Instagram", url: "https://www.instagram.com/denizlg24" },
  { label: "Email", url: "mailto:denizlgunes@oceaninformatix.com" },
];

function formatDate(date: Date) {
  return new Date(date).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export async function SimpleHome({ cvUrl }: { cvUrl: string }) {
  const [timeline, projects, blogs] = await Promise.all([
    getTimelineItemsByCategory(),
    getActiveProjects(),
    getActiveBlogs(),
  ]);
  const posts = [...blogs].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );

  return (
    <DocPage>
      <header className="border-b-2 border-accent-strong pb-5">
        <h1 className="font-calistoga text-4xl text-accent-strong sm:text-5xl">
          Deniz Lopes Güneş
        </h1>
        <p className="mt-2 text-sm">
          <CurrentAge /> years old · AI Engineer at Pandora · Copenhagen,
          Denmark
        </p>
        <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <a href={cvUrl} target="_blank" rel="noopener">
            Résumé (PDF)
          </a>
          <code className="font-mono text-xs no-underline">
            ssh me.denizlg24.com
          </code>
        </p>
      </header>

      <div className="mt-10">
        <DocSection id="about" title="About">
          <p>
            Engineer from Portugal, based in Copenhagen. AI Engineer at Pandora,
            architecting agentic systems that automate and optimise internal
            workflows.
          </p>
          <p className="mt-3">
            MSc in Computer Science and Engineering at DTU, specialising in chip
            design and hardware/software co-design. BSc at FEUP (2026); research
            internship at INESC TEC on GNN-guided CGRA mapping, first author at
            INForum 2026. Co-founder of Ocean Informatix. Former U19 national
            handball player and American football player in Germany.
          </p>
        </DocSection>

        {timelineSections.map(([key, title]) =>
          timeline[key].length > 0 ? (
            <DocSection
              key={key}
              id={key === "work" ? "experience" : key}
              title={title}
              count={timeline[key].length}
            >
              <DocRows>
                {timeline[key].map((item) => (
                  <DocRow
                    key={`${item.title}-${item.dateFrom}`}
                    aside={`${item.dateFrom} – ${item.dateTo ?? "now"}`}
                    title={item.title}
                  >
                    {item.subtitle}
                    {item.links ? <DocLinks links={item.links} /> : null}
                  </DocRow>
                ))}
              </DocRows>
            </DocSection>
          ) : null,
        )}

        {projects.length > 0 ? (
          <DocSection id="projects" title="Projects" count={projects.length}>
            <DocRows>
              {projects.map((project) => (
                <DocRow
                  key={project._id.toString()}
                  aside={project.tags.slice(0, 2).join(" · ")}
                  title={
                    <Link href={`/projects/${project._id}`}>
                      {project.title}
                    </Link>
                  }
                >
                  {project.subtitle}
                  <DocLinks links={project.links} />
                </DocRow>
              ))}
            </DocRows>
          </DocSection>
        ) : null}

        {posts.length > 0 ? (
          <DocSection id="writing" title="Writing" count={posts.length}>
            <DocRows>
              {posts.map((blog) => (
                <DocRow
                  key={blog._id}
                  aside={formatDate(blog.createdAt)}
                  title={<Link href={`/blog/${blog.slug}`}>{blog.title}</Link>}
                >
                  {blog.timeToRead} min read
                </DocRow>
              ))}
            </DocRows>
          </DocSection>
        ) : null}

        <DocSection id="contact" title="Contact">
          <DocLinks links={elsewhere} />
        </DocSection>
      </div>
    </DocPage>
  );
}
