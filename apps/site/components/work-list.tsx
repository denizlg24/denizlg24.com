import type { SiteProject } from "@repo/schemas/site";
import Link from "next/link";
import { splitTitle } from "@/lib/format";

export function WorkList({ projects }: { projects: SiteProject[] }) {
  return (
    <ol className="rows work">
      {projects.map((project) => {
        const { name, tagline } = splitTitle(project.title);
        return (
          <li key={project._id}>
            <h3>
              <Link href={`/projects/${project._id}`}>{name}</Link>
            </h3>
            {tagline ? <p className="tagline">{tagline}</p> : null}
            <p className="sum">{project.subtitle}</p>
            <p className="tags">{project.tags.slice(0, 5).join(", ")}</p>
          </li>
        );
      })}
    </ol>
  );
}
