import type { Metadata } from "next";
import { Playground } from "@/components/playground";
import { signedIn } from "@/lib/auth";
import { chatMessages, requestMessages } from "@/lib/conversation";
import { type SearchRecord, toParams } from "@/lib/filters";
import { loadModels } from "@/lib/models";
import { type PlaygroundStart, traceParams } from "@/lib/playground";
import { loadPromptLibrary } from "@/lib/prompts";
import { loadRequest } from "@/lib/requests";
import { loadTrace } from "@/lib/traces";

export const metadata: Metadata = { title: "Playground" };

/** Opened empty, on a trace (`?trace=`) or on a prompt (`?prompt=&version=`). */
export default async function PlaygroundPage({
  searchParams,
}: {
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const params = toParams(await searchParams);
  const traceId = params.get("trace");
  const [models, prompts, trace, stored] = await Promise.all([
    loadModels(),
    loadPromptLibrary(),
    traceId ? loadTrace(traceId) : null,
    traceId ? loadRequest(traceId) : null,
  ]);
  const usable = (id: string | null | undefined) =>
    models.find((model) => model.enabled && model.id === id)?.id;
  const fallback = models.find((model) => model.enabled)?.id ?? "";
  const start: PlaygroundStart = {
    model: fallback,
    messages: [],
    params: {},
    prompt: null,
  };
  if (trace && stored) {
    start.model = usable(trace.modelId) ?? fallback;
    start.messages = chatMessages(requestMessages(stored.request)).slice(-200);
    start.params = traceParams(trace.params ?? {});
  } else {
    const prompt = prompts.find((entry) => entry.id === params.get("prompt"));
    const wanted =
      Number(params.get("version")) || prompt?.productionVersion || null;
    const version =
      prompt?.versions.find((entry) => entry.version === wanted) ??
      prompt?.versions[0];
    if (prompt && version) {
      start.model = usable(version.modelId) ?? fallback;
      start.messages = version.messages;
      start.params = version.params;
      start.prompt = { id: prompt.id, version: version.version };
    }
  }
  return (
    <Playground
      key={params.toString()}
      start={start}
      models={models.map(({ id, enabled, defaultParams }) => ({
        id,
        enabled,
        defaultParams,
      }))}
      prompts={prompts.map(
        ({ id, name, productionVersion, latestVersion, versions }) => ({
          id,
          name,
          productionVersion,
          latestVersion,
          versions: versions.map(
            ({ version, messages, params: own, modelId, note }) => ({
              version,
              messages,
              params: own,
              modelId,
              note,
            }),
          ),
        }),
      )}
    />
  );
}
