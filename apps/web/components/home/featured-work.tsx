import { ArrowUpRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { getActiveProjects } from "@/lib/projects";

export async function FeaturedWork() {
  const projects = (await getActiveProjects()).filter(
    (project) => project.isFeatured,
  );

  return (
    <ol className="flex flex-col divide-y divide-border border-y border-border">
      {projects.map((project, index) => (
        <li key={project._id.toString()}>
          <Link
            href={`/projects/${project._id}`}
            className="group grid gap-6 py-8 md:grid-cols-[3rem_minmax(0,1fr)_minmax(0,22rem)] md:items-center"
          >
            <span className="text-xs tabular-nums text-muted-foreground">
              {String(index + 1).padStart(2, "0")}
            </span>
            <div className="min-w-0">
              <h3 className="flex items-start gap-2 font-calistoga text-2xl text-balance text-accent-strong sm:text-4xl">
                {project.title}
                <ArrowUpRight
                  className="mt-1 size-5 shrink-0 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
                  aria-hidden
                />
              </h3>
              <p className="mt-3 line-clamp-3 max-w-2xl text-sm text-muted-foreground sm:text-base">
                {project.subtitle}
              </p>
              <p className="mt-3 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                {project.tags.slice(0, 5).join(" · ")}
              </p>
            </div>
            {project.images[0] ? (
              <Image
                src={project.images[0]}
                alt=""
                width={960}
                height={540}
                className="aspect-video h-auto w-full rounded-sm object-cover transition-transform duration-500 group-hover:-translate-y-1"
              />
            ) : null}
          </Link>
        </li>
      ))}
    </ol>
  );
}
