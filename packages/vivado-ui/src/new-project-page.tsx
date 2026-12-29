"use client";

import {
  createVivadoProjectInputSchema,
  gitRemoteSchema,
  type VivadoProject,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { FilterTabs } from "@repo/ui/toolbar";
import { CircuitBoard, Loader2, Lock, SquareTerminal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { projectIdFromRepository } from "./design";
import { FieldRow, useParts } from "./design-form";
import { useVivado } from "./host";
import { Ago, useAction } from "./marks";
import { Picker } from "./picker";
import {
  ALL,
  projectQuery,
  projectsQuery,
  repositoriesQuery,
  useVivadoQuery,
} from "./query";
import { openTerminal } from "./terminals";

export function NewProjectPage() {
  const { client, routes, Frame } = useVivado();
  const router = useRouter();
  const repositories = useVivadoQuery(repositoriesQuery, ALL);
  const projects = useVivadoQuery(projectsQuery, ALL);
  const parts = useParts();
  const { pending, run } = useAction();
  const [source, setSource] = useState<"repository" | "empty">("repository");
  const [repository, setRepository] = useState<string | null>(null);
  const [ref, setRef] = useState("");
  const [typedId, setTypedId] = useState<string | null>(null);
  const [part, setPart] = useState<string | null>(null);
  const repositoryId = useId();
  const refId = useId();
  const nameId = useId();
  const partId = useId();

  const cloning = source === "repository";
  const name =
    typedId ??
    (cloning && repository ? projectIdFromRepository(repository) : "");
  const input = createVivadoProjectInputSchema.safeParse({
    id: name || undefined,
    repository: cloning ? (repository ?? undefined) : undefined,
    ref: cloning ? ref.trim() || undefined : undefined,
    design: part ? { part } : undefined,
  });
  const issue = (field: string) =>
    input.success
      ? null
      : (input.error.issues.find((each) => each.path[0] === field)?.message ??
        null);
  const taken = projects.data?.projects.some((project) => project.id === name);
  const nameError = taken ? "Exists" : issue("id");
  const ready = input.success && !taken && name && (!cloning || repository);
  const signedOut = repositories.data && repositories.data.account === null;

  const create = () =>
    run(async () => {
      if (!input.success) return;
      const project = await client.post<VivadoProject>("projects", input.data);
      projectQuery.prime(project.id, project);
      projectsQuery.invalidate(client);
      router.push(routes.project(project.id));
    });
  const signIn = () =>
    run(async () => {
      const terminal = await openTerminal(client, { kind: "shell" });
      await client.post(`terminals/${terminal.id}/input`, {
        kind: "input",
        data: "gh auth login\r",
      });
      router.push(routes.terminals(terminal.id));
    });

  return (
    <Frame
      title="New project"
      icon={<CircuitBoard />}
      crumbs={[{ label: "Vivado", href: routes.root }]}
      width="narrow"
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && !pending) void create();
        }}
      >
        <FilterTabs
          value={source}
          onChange={setSource}
          options={[
            { value: "repository", label: "Repository" },
            { value: "empty", label: "Empty" },
          ]}
        />
        {cloning ? (
          <>
            <FieldRow label="Repository" htmlFor={repositoryId}>
              <div className="flex items-center gap-2">
                <Picker
                  id={repositoryId}
                  label="Repository"
                  value={repository}
                  onChange={setRepository}
                  placeholder="owner/name, https:// or git@"
                  searchPlaceholder="owner/name, https:// or git@"
                  emptyLabel={
                    repositories.error ??
                    (repositories.data ? "No matches" : "Loading…")
                  }
                  validate={(text) => {
                    const result = gitRemoteSchema.safeParse(text);
                    return result.success
                      ? null
                      : (result.error.issues[0]?.message ?? "Invalid");
                  }}
                  options={(repositories.data?.repositories ?? []).map(
                    (each) => ({
                      value: each.name,
                      keywords: [each.description ?? ""],
                      hint: (
                        <span className="inline-flex items-center gap-1.5">
                          {each.private ? (
                            <Lock className="size-3" aria-label="Private" />
                          ) : null}
                          {each.pushedAt ? <Ago value={each.pushedAt} /> : null}
                        </span>
                      ),
                    }),
                  )}
                />
                {signedOut ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void signIn()}
                    className="font-mono text-xs"
                  >
                    <SquareTerminal />
                    gh auth login
                  </Button>
                ) : null}
              </div>
            </FieldRow>
            <FieldRow
              label="Branch or tag"
              htmlFor={refId}
              error={issue("ref")}
            >
              <Input
                id={refId}
                value={ref}
                placeholder="default"
                spellCheck={false}
                autoCapitalize="off"
                aria-invalid={issue("ref") ? true : undefined}
                onChange={(event) => setRef(event.target.value)}
                className="font-mono text-xs text-accent-strong placeholder:text-muted-foreground/60 md:text-xs"
              />
            </FieldRow>
          </>
        ) : null}
        <FieldRow label="Name" htmlFor={nameId} error={name ? nameError : null}>
          <Input
            id={nameId}
            value={name}
            spellCheck={false}
            autoCapitalize="off"
            aria-invalid={name && nameError ? true : undefined}
            onChange={(event) => setTypedId(event.target.value)}
            className="text-accent-strong"
          />
        </FieldRow>
        <FieldRow label="Part" htmlFor={partId}>
          <Picker
            id={partId}
            mono
            clearable
            label="Part"
            value={part}
            onChange={setPart}
            options={parts.options}
            emptyLabel={parts.emptyLabel}
          />
        </FieldRow>
        <div className="flex justify-end">
          <Button type="submit" disabled={!ready || pending}>
            {pending ? <Loader2 className="animate-spin" /> : null}
            Create
          </Button>
        </div>
      </form>
    </Frame>
  );
}
