import "server-only";

import { randomBytes } from "node:crypto";
import { createLatexProjectFromTemplate } from "@repo/latex-editor/templates";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import * as Y from "yjs";

import { db } from "@/db";
import {
  assets,
  builds,
  invites,
  members,
  people,
  projects,
  snapshots,
} from "@/db/schema";
import { HttpError } from "@/lib/http/route";
import { fromManifest, type Manifest, toManifest } from "@/lib/project/doc";
import type { Role } from "@/lib/project/roles";
import { keepVersion } from "@/lib/project/versions";
import { publish } from "@/lib/sync/bus";
import { loadDoc } from "@/lib/sync/log";
import { bookFor, type TemplateId } from "@/lib/templates";
import type { Viewer } from "@/lib/viewer";

const MAX_PROJECTS = 200;

export interface Collaborator {
  id: string;
  name: string;
  role: Role;
}

export interface ProjectCard {
  id: string;
  name: string;
  template: TemplateId;
  role: Role;
  editedAt: string;
  editedBy: string | null;
  archived: boolean;
  isTemplate: boolean;
  people: Collaborator[];
  build: { id: string; ok: boolean; pages: number } | null;
}

export async function listProjects(viewer: Viewer): Promise<ProjectCard[]> {
  const rows = await db
    .select({ project: projects, role: members.role, editor: people.name })
    .from(members)
    .innerJoin(projects, eq(projects.id, members.projectId))
    .leftJoin(people, eq(people.id, projects.editedBy))
    .where(eq(members.personId, viewer.id))
    .orderBy(desc(projects.editedAt));
  const ids = rows.map((row) => row.project.id);
  if (!ids.length) return [];
  const [team, latest] = await Promise.all([
    db
      .select({
        project: members.projectId,
        id: people.id,
        name: people.name,
        role: members.role,
      })
      .from(members)
      .innerJoin(people, eq(people.id, members.personId))
      .where(inArray(members.projectId, ids))
      .orderBy(asc(members.createdAt)),
    db
      .selectDistinctOn([builds.projectId], {
        project: builds.projectId,
        id: builds.id,
        ok: builds.ok,
        pages: builds.pages,
      })
      .from(builds)
      .where(and(inArray(builds.projectId, ids), eq(builds.ok, true)))
      .orderBy(builds.projectId, desc(builds.createdAt)),
  ]);
  return rows.map(({ project, role, editor }) => {
    const build = latest.find((row) => row.project === project.id);
    return {
      id: project.id,
      name: project.name,
      template: project.template,
      role,
      editedAt: project.editedAt.toISOString(),
      editedBy: editor,
      archived: project.archivedAt !== null,
      isTemplate: project.isTemplate,
      people: team
        .filter((row) => row.project === project.id)
        .map(({ id, name, role }) => ({ id, name, role })),
      build: build ? { id: build.id, ok: build.ok, pages: build.pages } : null,
    };
  });
}

export async function createProject(options: {
  viewer: Viewer;
  name: string;
  template: TemplateId;
  manifest: Manifest;
  assets?: { sha: string; body: Uint8Array }[];
  isTemplate?: boolean;
}): Promise<string> {
  const { viewer, name, template, manifest, isTemplate = false } = options;
  const [owned] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(projects)
    .where(eq(projects.ownerId, viewer.id));
  if ((owned?.count ?? 0) >= MAX_PROJECTS)
    throw new HttpError(409, `You have reached ${MAX_PROJECTS} projects`);
  const doc = fromManifest(manifest);
  const settled = toManifest(doc);
  const id = await db.transaction(async (tx) => {
    const [project] = await tx
      .insert(projects)
      .values({
        name,
        template,
        isTemplate,
        ownerId: viewer.id,
        editedBy: viewer.id,
      })
      .returning({ id: projects.id });
    if (!project) throw new Error("The project was not created");
    await tx.insert(snapshots).values({
      projectId: project.id,
      seq: 0,
      state: Y.encodeStateAsUpdate(doc),
    });
    await tx
      .insert(members)
      .values({ projectId: project.id, personId: viewer.id, role: "owner" });
    const unique = new Map(options.assets?.map((asset) => [asset.sha, asset]));
    for (const asset of unique.values())
      await tx.insert(assets).values({
        projectId: project.id,
        sha: asset.sha,
        size: asset.body.byteLength,
        body: asset.body,
      });
    return project.id;
  });
  await keepVersion({
    projectId: id,
    seq: 0,
    manifest: settled,
    authors: [viewer.id],
  });
  return id;
}

const texSafe = (value: string) =>
  value.replace(/[\\{}~^&%$#_]/g, (character) =>
    "\\~^".includes(character) ? " " : `\\${character}`,
  );

export function templateManifest(id: TemplateId, name: string): Manifest {
  const project = createLatexProjectFromTemplate(bookFor(id).source, name);
  return {
    main: project.mainFile,
    files: project.entries.flatMap((entry) =>
      entry.kind === "file" && entry.encoding === "utf8"
        ? [
            {
              id: entry.id,
              path: entry.path,
              text: entry.content.replace(
                /\\title\{(?:Paper|Article|Thesis|Document) Title\}/,
                () => `\\title{${texSafe(name)}}`,
              ),
            },
          ]
        : [],
    ),
  };
}

/** A copy on its own: a duplicate, a template, or a project begun from one. */
export async function duplicateProject(
  projectId: string,
  viewer: Viewer,
  as: { name?: string; isTemplate: boolean },
): Promise<string> {
  const [source] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId));
  const loaded = await loadDoc(projectId);
  if (!source || !loaded) throw new HttpError(404, "No such project");
  const manifest = toManifest(loaded.doc);
  const used = manifest.files.flatMap((file) =>
    file.asset ? [file.asset.sha] : [],
  );
  const bodies = used.length
    ? await db
        .select({ sha: assets.sha, body: assets.body })
        .from(assets)
        .where(and(eq(assets.projectId, projectId), inArray(assets.sha, used)))
    : [];
  const id = await createProject({
    viewer,
    name: as.name ?? `${source.name} copy`.slice(0, 100),
    template: source.template,
    manifest,
    assets: bodies,
    isTemplate: as.isTemplate,
  });
  // Its pages come along, so the copy has something to show straight away.
  await db.execute(sql`
    insert into builds (project_id, input_hash, ok, pages, pdf, synctex, log, diagnostics, person_id, ms)
    select ${id}, input_hash, ok, pages, pdf, synctex, log, diagnostics, ${viewer.id}, ms
    from builds where project_id = ${projectId} and ok
    order by created_at desc limit 1`);
  return id;
}

export async function openProject(projectId: string, viewer: Viewer) {
  const [row] = await db
    .update(members)
    .set({ openedAt: new Date() })
    .where(
      and(eq(members.projectId, projectId), eq(members.personId, viewer.id)),
    )
    .returning({ role: members.role });
  if (!row) return null;
  const [project] = await db
    .select({
      name: projects.name,
      template: projects.template,
      isTemplate: projects.isTemplate,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  return project ? { ...project, role: row.role } : null;
}

export async function listMembers(projectId: string): Promise<Collaborator[]> {
  return db
    .select({ id: people.id, name: people.name, role: members.role })
    .from(members)
    .innerJoin(people, eq(people.id, members.personId))
    .where(eq(members.projectId, projectId))
    .orderBy(asc(members.createdAt));
}

export type InviteRole = Exclude<Role, "owner">;

export async function listInvites(
  projectId: string,
): Promise<{ role: InviteRole; token: string }[]> {
  return db
    .select({ role: invites.role, token: invites.token })
    .from(invites)
    .where(eq(invites.projectId, projectId));
}

/** A new link for a role; the previous one stops working. */
export async function renewInvite(
  projectId: string,
  role: InviteRole,
): Promise<string> {
  const token = randomBytes(18).toString("base64url");
  await db
    .insert(invites)
    .values({ projectId, role, token })
    .onConflictDoUpdate({
      target: [invites.projectId, invites.role],
      set: { token, createdAt: new Date() },
    });
  return token;
}

export async function acceptInvite(
  projectId: string,
  token: string,
  viewer: Viewer,
): Promise<boolean> {
  const [invite] = await db
    .select({ role: invites.role })
    .from(invites)
    .where(and(eq(invites.projectId, projectId), eq(invites.token, token)));
  if (!invite) return false;
  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ role: members.role })
      .from(members)
      .where(
        and(eq(members.projectId, projectId), eq(members.personId, viewer.id)),
      )
      .for("update");
    if (!existing)
      await tx
        .insert(members)
        .values({ projectId, personId: viewer.id, role: invite.role })
        .onConflictDoNothing();
    // A link never takes anything away from somebody who already has more.
    else if (existing.role === "viewer" && invite.role === "editor")
      await tx
        .update(members)
        .set({ role: "editor" })
        .where(
          and(
            eq(members.projectId, projectId),
            eq(members.personId, viewer.id),
          ),
        );
  });
  await membersChanged(projectId);
  return true;
}

export async function membersChanged(projectId: string): Promise<void> {
  await publish({ kind: "access", project: projectId });
  await publish({
    kind: "notice",
    project: projectId,
    notice: { type: "members" },
  });
}
