"use client";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@repo/ui/empty";
import { FolderGit2, RefreshCcwIcon, Trash2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { useLook } from "@/components/look/use-look";
import { ParticleMorph } from "@/components/looks/projects/particle-morph";
import { Button } from "@/components/ui/button";
import type { ILeanProject } from "@/models/Project";

export const ProjectsSection = ({
  initialProjects,
}: {
  initialProjects: ILeanProject[];
}) => {
  const searchParams = useSearchParams();
  const query = searchParams.get("query") || "";
  const selectedTopics = searchParams.getAll("topics") || [];
  const look = useLook();
  const projects = useMemo(() => {
    if (!query && selectedTopics.length === 0) return initialProjects;

    const lowerQuery = query.toLowerCase().trim();

    return initialProjects
      .map((project) => {
        if (
          selectedTopics.length > 0 &&
          !project.topicGroups?.some((group) => selectedTopics.includes(group))
        ) {
          return null;
        }

        if (!lowerQuery) {
          return { ...project, score: 1 };
        }

        let score = 0;
        const title = project.title?.toLowerCase() || "";
        const subtitle = project.subtitle?.toLowerCase() || "";
        const markdown = project.markdown?.toLowerCase() || "";

        if (title.includes(lowerQuery)) {
          score += 10;
          if (title.startsWith(lowerQuery)) score += 5;
        }

        if (subtitle.includes(lowerQuery)) {
          score += 5;
        }

        if (markdown.includes(lowerQuery)) {
          score += 1;
        }

        if (score === 0) return null;

        return { ...project, score };
      })
      .filter((item): item is ILeanProject & { score: number } => item !== null)
      .sort((a, b) => b.score - a.score);
  }, [initialProjects, query, selectedTopics]);

  if (projects.length === 0)
    return (
      <>
        {query || selectedTopics.length > 0 ? (
          <p className="col-span-full text-sm text-left ">
            Displaying {projects.length} project(s) matching your filters.
          </p>
        ) : (
          <p className="col-span-full text-sm text-left ">
            Displaying {projects.length} active project(s).
          </p>
        )}
        <Empty className="col-span-full">
          <EmptyHeader className="max-w-lg!">
            <EmptyMedia variant="icon">
              <FolderGit2 />
            </EmptyMedia>
            <EmptyTitle>No projects to display</EmptyTitle>
            <EmptyDescription>
              {query || selectedTopics.length > 0
                ? "Whoops. There are no projects matching your filters. Maybe I have to work harder, or maybe you should adjust your filters..."
                : "Whoops. There are no projects to display. Either I broke something or I'm a fraud that has never done anything. You decide..."}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild variant="outline" size="sm">
              <Link href={"/projects"}>
                {query || selectedTopics.length > 0 ? (
                  <>
                    <Trash2 /> Clear filters
                  </>
                ) : (
                  <>
                    <RefreshCcwIcon />
                    Refresh
                  </>
                )}
              </Link>
            </Button>
          </EmptyContent>
        </Empty>
      </>
    );

  const summary =
    query || selectedTopics.length > 0
      ? `Displaying ${projects.length} project(s) matching your filters.`
      : `Displaying ${projects.length} active project(s).`;

  return (
    <>
      <p className="text-sm text-left text-muted-foreground">{summary}</p>
      {look !== "simple" ? (
        <ParticleMorph
          className="mt-6 text-left look-simple:hidden"
          projects={projects.map((project) => ({
            id: project._id.toString(),
            title: project.title,
            subtitle: project.subtitle,
            image: project.images[0] ?? "",
            modelUrl: project.modelUrl || undefined,
            tags: project.tags,
            href: `/projects/${project._id}`,
          }))}
        />
      ) : null}
    </>
  );
};
