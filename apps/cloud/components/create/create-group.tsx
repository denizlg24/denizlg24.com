"use client";

import type { PlatformErrorDetail } from "@repo/schemas/platform";
import { formatGroupId, PLATFORM_API_PREFIX } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Section } from "@repo/ui/section";
import { Layers, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ErrorBlock } from "@/components/console/code-block";
import {
  newRow,
  rowsInvalid,
  type TagRow,
  TagRows,
  tagsOf,
} from "@/components/console/tag-rows";
import { useUrlState } from "@/components/console/use-url-state";
import { DiffLine } from "@/components/resource/plan-view";
import { tagVocabulary } from "@/lib/console/complete";
import { checkName, suggestGroupName } from "@/lib/console/create-model";
import { diffValues } from "@/lib/console/diff";
import { groupHref } from "@/lib/console/routes";
import { groupHcl } from "@/lib/console/terraform";
import { platform } from "@/lib/platform";
import { ALL, estateQuery, groupsQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { CheckMark, ChoiceInput, FieldRow, TextInput } from "./controls";
import { RequestRail } from "./request-rail";
import { detailOf, GROUP_TYPE, typeOptions } from "./shared";

const STARTING_KEYS = ["product", "stage"];

/** `/new?type=group`: a group is a name and its tags, created inline. */
export function CreateGroup() {
  const url = useUrlState();
  const router = useRouter();
  const groups = useQuery(groupsQuery, ALL);
  const estate = useQuery(estateQuery, ALL);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [rows, setRows] = useState<TagRow[]>(() =>
    STARTING_KEYS.map((key) => ({ ...newRow(), key })),
  );
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<PlatformErrorDetail | null>(null);

  const taken = new Set((groups.data ?? []).map((group) => group.name));
  const tags = tagsOf(rows);
  const suggested = suggestGroupName(tags, taken);
  const name = nameDraft ?? suggested;
  const nameCheck = checkName(name, taken);
  const tagsInvalid = rowsInvalid(rows);
  const ready = nameCheck.status === "ok" && !tagsInvalid && !pending;
  const vocabulary = tagVocabulary([
    ...(groups.data ?? []).map((group) => group.tags),
    ...(estate.data ?? []).map((resource) => resource.tags),
  ]);
  const diffs = diffValues({}, tags, "tags");

  const create = async () => {
    setPending(true);
    setFailure(null);
    try {
      await platform.groups.put(name, { tags }, { ifNoneMatch: "*" });
      groupsQuery.invalidate(ALL);
      router.push(groupHref(name));
    } catch (error) {
      setFailure(detailOf(error));
      setPending(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col px-4 pt-6 pb-16 md:px-8 md:pt-8">
      <div className="grid gap-x-16 gap-y-10 xl:grid-cols-[minmax(0,40rem)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-9">
          <header className="flex flex-col gap-2">
            <div className="flex items-start gap-3">
              <Layers
                aria-hidden
                className="mt-2.5 size-5 text-muted-foreground"
              />
              <h1 className="font-calistoga text-3xl leading-tight text-accent-strong">
                New resource group
              </h1>
            </div>
            <p className="pl-8 font-mono text-xs break-all text-muted-foreground">
              {formatGroupId(name || "{name}")}
            </p>
          </header>

          <Section title="Group">
            <div className="flex flex-col gap-3.5">
              <FieldRow label="Type" htmlFor="field-type">
                <ChoiceInput
                  id="field-type"
                  value={GROUP_TYPE}
                  options={typeOptions()}
                  searchPlaceholder="Type"
                  onChange={(next) => url.set({ type: next })}
                />
              </FieldRow>
              <FieldRow
                label="Name"
                htmlFor="field-name"
                issue={
                  nameCheck.status === "invalid" ? nameCheck.message : null
                }
              >
                <div className="flex items-center gap-3">
                  <TextInput
                    id="field-name"
                    autoFocus
                    value={name}
                    onChange={(event) => setNameDraft(event.target.value)}
                    invalid={
                      nameCheck.status === "invalid" ||
                      nameCheck.status === "taken"
                    }
                    placeholder={suggested || "product-stage"}
                    className="font-mono text-xs"
                  />
                  <span className="w-28 shrink-0">
                    {nameCheck.status === "ok" ? (
                      <CheckMark ok>free</CheckMark>
                    ) : nameCheck.status === "taken" ? (
                      <CheckMark ok={false}>taken</CheckMark>
                    ) : null}
                  </span>
                </div>
                {nameDraft !== null && suggested && nameDraft !== suggested ? (
                  <button
                    type="button"
                    onClick={() => setNameDraft(null)}
                    className="w-fit text-xs text-muted-foreground hover:text-accent-strong"
                  >
                    Use <span className="font-mono">{suggested}</span>
                  </button>
                ) : null}
              </FieldRow>
            </div>
          </Section>

          <Section
            title="Tags"
            count={Object.keys(tags).length}
            actions={
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                onClick={() => {
                  const row = newRow();
                  setRows([row, ...rows]);
                  setEditing(row.id);
                }}
              >
                <Plus />
                Add
              </Button>
            }
          >
            <div className="pl-4">
              <TagRows
                rows={rows}
                base={{}}
                onChange={setRows}
                editing={editing}
                onEditingChange={setEditing}
                vocabulary={vocabulary}
              />
            </div>
          </Section>

          <Section title="Plan">
            {ready || pending ? (
              <div className="flex flex-col gap-1">
                <ul className="flex flex-col">
                  {diffs.map((diff) => (
                    <DiffLine key={diff.path} diff={diff} />
                  ))}
                </ul>
                <p className="text-[11px] text-muted-foreground">
                  create · inline · local diff
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">—</p>
            )}
            {failure ? <ErrorBlock error={failure} /> : null}
            <div className="flex items-center gap-1 pt-1">
              <Button disabled={!ready} onClick={() => void create()}>
                Apply
              </Button>
              <Button variant="ghost" asChild>
                <Link href="/groups">Cancel</Link>
              </Button>
            </div>
          </Section>
        </div>

        <aside aria-label="Request" className="hidden min-w-0 xl:block">
          <div className="sticky top-28">
            <RequestRail
              method="PUT"
              path={`${PLATFORM_API_PREFIX}${formatGroupId(name || "{name}")}`}
              body={{ tags }}
              hcl={groupHcl(name, tags)}
            />
          </div>
        </aside>
      </div>
    </div>
  );
}
