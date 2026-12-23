import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import type { EvalRunInput } from "@repo/llm-core/contract";
import type { Metadata } from "next";
import { EvalForm } from "@/components/eval-form";
import { FreshForm } from "@/components/fresh-form";
import { signedIn } from "@/lib/auth";
import { loadDatasets } from "@/lib/datasets";
import { loadRun } from "@/lib/evals";
import { type SearchRecord, toParams } from "@/lib/filters";
import { loadModels } from "@/lib/models";
import { loadPromptLibrary } from "@/lib/prompts";

export const metadata: Metadata = { title: "New eval" };

/** Prefilled from a run (`?from=`) or a dataset (`?dataset=`). */
export default async function NewEvalPage({
  searchParams,
}: {
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const query = toParams(await searchParams);
  const from = query.get("from");
  const [source, datasets, models, prompts] = await Promise.all([
    from ? loadRun(from) : null,
    loadDatasets(),
    loadModels(),
    loadPromptLibrary(),
  ]);
  const start: EvalRunInput = source
    ? {
        name: "",
        datasetId: source.datasetId,
        modelId: source.modelId,
        promptId: source.promptId,
        promptVersion: source.promptVersion,
        params: source.params,
        scorers: source.scorers,
      }
    : {
        name: "",
        datasetId:
          datasets.find((dataset) => dataset.id === query.get("dataset"))?.id ??
          "",
        modelId: models.find((model) => model.enabled)?.id ?? "",
        promptId: null,
        promptVersion: null,
        params: {},
        scorers: [{ kind: "exact", ignoreCase: true }],
      };
  return (
    <ConsolePage>
      <ConsoleTitle
        crumbs={[{ href: "/evals", label: "Evals" }]}
        title="New eval"
      />
      <FreshForm>
        <EvalForm
          key={query.toString()}
          start={start}
          choices={{
            datasets: datasets.map(({ id, name, items, expected }) => ({
              id,
              name,
              items,
              expected,
            })),
            models: models.map(({ id, enabled, defaultParams }) => ({
              id,
              enabled,
              defaultParams,
            })),
            prompts: prompts.map(
              ({ id, name, productionVersion, versions }) => ({
                id,
                name,
                productionVersion,
                versions: versions.map(({ version, note, params }) => ({
                  version,
                  note,
                  params,
                })),
              }),
            ),
          }}
        />
      </FreshForm>
    </ConsolePage>
  );
}
