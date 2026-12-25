import { WorkList } from "@/components/work-list";
import { getContent } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Work",
  description: "Products, platforms and research by Deniz Lopes Güneş.",
  path: "/projects",
});

export default async function ProjectsPage() {
  const { projects } = await getContent();
  return (
    <div className="page">
      <header>
        <h1>Work</h1>
      </header>
      <div className="section">
        <h2>{projects.length} projects</h2>
        <div>
          <WorkList projects={projects} />
        </div>
      </div>
    </div>
  );
}
