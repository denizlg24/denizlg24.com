"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDeferredValue, useMemo, useState, useTransition } from "react";

import { AssistantSetup } from "@/components/ai/setup";
import { useConfirm } from "@/components/dialog";
import { Faces } from "@/components/faces";
import {
  MoreIcon,
  PlusIcon,
  SearchIcon,
  SortIcon,
  UploadIcon,
} from "@/components/icons";
import { Menu } from "@/components/menu";
import { Toaster, toast } from "@/components/toast";
import { call, messageOf } from "@/lib/api";
import type { ProjectCard } from "@/lib/projects";
import { BOOKS, bookFor, isTemplateId, type TemplateId } from "@/lib/templates";
import { ago } from "@/lib/time";
import { ImportProject } from "./import-project";
import { NewProject, NewProjectForm } from "./new-project";
import { RenameProject } from "./rename-project";
import { SaveTemplate } from "./save-template";

const VIEWS = ["All", "Mine", "Shared", "Archived", "Templates"] as const;
type View = (typeof VIEWS)[number];

export type Begin =
  /** A format, or the id of a saved template. */
  { kind: "new"; start: string } | { kind: "import"; link: string };

const inView = (project: ProjectCard, view: View) =>
  view === "Templates" || project.isTemplate
    ? view === "Templates" && project.isTemplate
    : view === "Archived"
      ? project.archived
      : !project.archived &&
        (view === "All" || (project.role === "owner") === (view === "Mine"));

type Column = "name" | "format" | "edited";
interface Sort {
  by: Column;
  down: boolean;
}

const COMPARE: Record<Column, (a: ProjectCard, b: ProjectCard) => number> = {
  name: (a, b) => a.name.localeCompare(b.name),
  format: (a, b) =>
    bookFor(a.template).name.localeCompare(bookFor(b.template).name),
  edited: (a, b) => a.editedAt.localeCompare(b.editedAt),
};

function SortHeader({
  column,
  sort,
  onSort,
  children,
}: {
  column: Column;
  sort: Sort;
  onSort: (sort: Sort) => void;
  children: string;
}) {
  const active = sort.by === column;
  return (
    <th
      scope="col"
      className={`col-${column}`}
      aria-sort={active ? (sort.down ? "descending" : "ascending") : "none"}
    >
      <button
        type="button"
        onClick={() =>
          onSort({
            by: column,
            down: active ? !sort.down : column === "edited",
          })
        }
      >
        {children}
        <SortIcon direction={active ? (sort.down ? "down" : "up") : null} />
      </button>
    </th>
  );
}

export function Dashboard({
  viewer,
  projects,
  signOutUrl,
  begin,
}: {
  viewer: { id: string; name: string };
  projects: ProjectCard[];
  signOutUrl: string;
  begin: Begin | null;
}) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [view, setView] = useState<View>("All");
  const [format, setFormat] = useState<TemplateId | "">("");
  const [sort, setSort] = useState<Sort>({ by: "edited", down: true });
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const [open, setOpen] = useState<Begin | null>(begin);
  const [assistant, setAssistant] = useState(false);
  const [renaming, setRenaming] = useState<ProjectCard | null>(null);
  const [saving, setSaving] = useState<ProjectCard | null>(null);
  const { confirm, element } = useConfirm();

  const shown = useMemo(() => {
    const words = deferred.toLowerCase().split(/\s+/).filter(Boolean);
    const direction = sort.down ? -1 : 1;
    return projects
      .filter((project) => {
        if (!inView(project, view)) return false;
        if (format && project.template !== format) return false;
        const text = [project.name, ...project.people.map((who) => who.name)]
          .join(" ")
          .toLowerCase();
        return words.every((word) => text.includes(word));
      })
      .sort((a, b) => COMPARE[sort.by](a, b) * direction);
  }, [projects, deferred, view, format, sort]);
  const used = BOOKS.filter((book) =>
    projects.some((project) => project.template === book.id),
  );

  const act = async (what: () => Promise<unknown>, done?: string) => {
    try {
      await what();
      startTransition(() => router.refresh());
      if (done) toast(done);
    } catch (error) {
      toast(messageOf(error));
    }
  };
  const close = () => {
    setOpen(null);
    if (begin) router.replace("/dashboard");
  };

  const actions = (project: ProjectCard) => {
    const path = `/api/projects/${project.id}`;
    const own = project.role === "owner";
    return [
      project.isTemplate && {
        label: "New project from this",
        run: () => setOpen({ kind: "new", start: project.id }),
      },
      own && { label: "Rename", run: () => setRenaming(project) },
      !project.isTemplate && {
        label: "Save as a template",
        run: () => setSaving(project),
      },
      {
        label: "Duplicate",
        run: () =>
          act(
            () =>
              call(`${path}/duplicate`, {
                method: "POST",
                json: { isTemplate: project.isTemplate },
              }),
            "Duplicated",
          ),
      },
      { label: "Download source", href: `${path}/archive` },
      project.build && {
        label: "Download PDF",
        href: `${path}/pdf?build=${project.build.id}&download`,
      },
      own &&
        !project.isTemplate && {
          label: project.archived ? "Move out of archive" : "Archive",
          run: () =>
            act(
              () =>
                call(path, {
                  method: "PATCH",
                  json: { archived: !project.archived },
                }),
              project.archived ? "Back in your projects" : "Archived",
            ),
        },
      own
        ? {
            label: "Delete",
            danger: true,
            run: () =>
              confirm({
                title: `Delete ${project.name}?`,
                body:
                  project.people.length > 1
                    ? "It disappears for everyone on it, with every version. This cannot be undone."
                    : "Its files and every version go with it. This cannot be undone.",
                action: "Delete",
                run: () =>
                  act(() => call(path, { method: "DELETE" }), "Deleted"),
              }),
          }
        : {
            label: "Leave",
            danger: true,
            run: () =>
              confirm({
                title: `Leave ${project.name}?`,
                body: "You will need a new link to come back.",
                action: "Leave",
                run: () =>
                  act(
                    () => call(`${path}/members`, { method: "DELETE" }),
                    "You left",
                  ),
              }),
          },
    ];
  };

  const none = projects.length === 0;
  const start = open?.kind === "new" ? open.start : "article";
  const templates = projects.filter((project) => project.isTemplate);
  return (
    <div className="dashboard">
      <header>
        <Link href="/">latex.denizlg24.com</Link>
        <button
          type="button"
          className="quiet-button"
          onClick={() => setAssistant(true)}
        >
          Assistant
        </button>
        <Menu
          label="Account"
          className="quiet-button"
          trigger={viewer.name}
          items={[
            { label: "Credits", href: "/credits" },
            { label: "Sign out", href: signOutUrl },
          ]}
        />
      </header>

      <main aria-busy={busy}>
        <div className="dashboard-head">
          <h1>{none ? "Your first project" : "Projects"}</h1>
          <button
            type="button"
            className="quiet-button"
            onClick={() => setOpen({ kind: "import", link: "" })}
          >
            <UploadIcon /> Import
          </button>
          {!none && (
            <button
              type="button"
              className="button"
              onClick={() => setOpen({ kind: "new", start: "article" })}
            >
              <PlusIcon /> New project
            </button>
          )}
        </div>

        {none ? (
          <section className="first" aria-label="Your first project">
            <NewProjectForm start={start} templates={[]} />
          </section>
        ) : (
          <>
            <div className="dashboard-tools">
              <fieldset className="views">
                <legend className="sr">Show</legend>
                {VIEWS.map((name) => (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={view === name}
                    onClick={() => setView(name)}
                  >
                    {name}{" "}
                    <small>
                      {projects.filter((entry) => inView(entry, name)).length}
                    </small>
                  </button>
                ))}
              </fieldset>
              {used.length > 1 && (
                <select
                  className="field"
                  aria-label="Format"
                  value={format}
                  onChange={(event) => {
                    const { value } = event.target;
                    setFormat(isTemplateId(value) ? value : "");
                  }}
                >
                  <option value="">All formats</option>
                  {used.map((book) => (
                    <option key={book.id} value={book.id}>
                      {book.name}
                    </option>
                  ))}
                </select>
              )}
              <label className="search">
                <SearchIcon />
                <span className="sr">Search projects and people</span>
                <input
                  type="search"
                  placeholder="Search projects and people"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            </div>

            <table className="projects">
              <thead>
                <tr>
                  <SortHeader column="name" sort={sort} onSort={setSort}>
                    Name
                  </SortHeader>
                  <SortHeader column="format" sort={sort} onSort={setSort}>
                    Format
                  </SortHeader>
                  <th scope="col" className="col-people">
                    People
                  </th>
                  <th scope="col" className="col-pages">
                    Pages
                  </th>
                  <SortHeader column="edited" sort={sort} onSort={setSort}>
                    Last edited
                  </SortHeader>
                  <th scope="col" className="col-more">
                    <span className="sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((project) => (
                  <tr key={project.id}>
                    <th scope="row" className="col-name">
                      <Link href={`/doc/${project.id}`}>
                        <span
                          className="swatch"
                          style={{
                            background: bookFor(project.template).cloth,
                          }}
                        />
                        <span className="project-name">{project.name}</span>
                      </Link>
                    </th>
                    <td className="col-format">
                      {bookFor(project.template).name}
                    </td>
                    <td className="col-people">
                      {project.people.length > 1 ? (
                        <Faces people={project.people} />
                      ) : (
                        "Only you"
                      )}
                    </td>
                    <td className="col-pages">{project.build?.pages ?? "–"}</td>
                    <td className="col-edited" suppressHydrationWarning>
                      {ago(project.editedAt)}
                      {project.editedBy &&
                        project.people.length > 1 &&
                        ` by ${project.editedBy === viewer.name ? "you" : project.editedBy}`}
                    </td>
                    <td className="col-more">
                      <Menu
                        label={`Actions for ${project.name}`}
                        trigger={<MoreIcon />}
                        items={actions(project)}
                      />
                    </td>
                  </tr>
                ))}
                {!shown.length && (
                  <tr className="nothing">
                    <td colSpan={6}>
                      {query || format
                        ? "No project matches"
                        : view === "Archived"
                          ? "Nothing archived"
                          : view === "Shared"
                            ? "Nobody has shared a project with you yet"
                            : view === "Templates"
                              ? "Open a project’s menu and choose Save as a template"
                              : "Nothing here"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </>
        )}
      </main>

      <NewProject
        open={open?.kind === "new" && !none}
        start={start}
        templates={templates}
        onClose={close}
      />
      <ImportProject
        open={open?.kind === "import"}
        link={open?.kind === "import" ? open.link : ""}
        onClose={close}
      />
      <RenameProject
        project={renaming}
        onClose={() => setRenaming(null)}
        onDone={() => startTransition(() => router.refresh())}
      />
      <SaveTemplate
        project={saving}
        onClose={() => setSaving(null)}
        onDone={() => startTransition(() => router.refresh())}
      />
      <AssistantSetup open={assistant} onClose={() => setAssistant(false)} />
      {element}
      <Toaster />
    </div>
  );
}
