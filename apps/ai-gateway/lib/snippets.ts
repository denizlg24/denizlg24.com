export interface Snippet {
  id: string;
  label: string;
  /** Where it goes, when that is a file. */
  file?: string;
  code: string;
}

const py = (value: string) => JSON.stringify(value);

/** Ready to paste, for one key, model and base URL. */
export function keySnippets({
  base,
  model,
  secret,
}: {
  base: string;
  model: string;
  secret: string;
}): Snippet[] {
  return [
    {
      id: "curl",
      label: "curl",
      code: `curl ${base}/v1/chat/completions \\
  -H "Authorization: Bearer ${secret}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}",
    "messages": [{ "role": "user", "content": "Hello" }],
    "stream": true
  }'`,
    },
    {
      id: "codex",
      label: "Codex",
      file: "~/.codex/config.toml",
      code: `# export LLMS_API_KEY=${secret}
model = "${model}"
model_provider = "llms"

[model_providers.llms]
name = "llms"
base_url = "${base}/v1"
env_key = "LLMS_API_KEY"
wire_api = "responses"`,
    },
    {
      id: "claude",
      label: "Claude Code",
      code: `export ANTHROPIC_BASE_URL=${base}
export ANTHROPIC_AUTH_TOKEN=${secret}
export ANTHROPIC_MODEL=${model}
export ANTHROPIC_SMALL_FAST_MODEL=${model}
claude`,
    },
    {
      id: "ai-sdk",
      label: "AI SDK",
      code: `import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { streamText } from "ai";

const llms = createOpenAICompatible({
  name: "llms",
  baseURL: "${base}/v1",
  apiKey: "${secret}",
});

const { textStream } = streamText({
  model: llms("${model}"),
  prompt: "Hello",
});`,
    },
    {
      id: "python",
      label: "Python",
      code: `from openai import OpenAI

client = OpenAI(base_url=${py(`${base}/v1`)}, api_key=${py(secret)})

stream = client.chat.completions.create(
    model=${py(model)},
    messages=[{"role": "user", "content": "Hello"}],
    stream=True,
)
for chunk in stream:
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="")`,
    },
  ];
}

export function promptSnippets({
  base,
  model,
  name,
  version,
  variables,
}: {
  base: string;
  model: string;
  name: string;
  /** Null follows production. */
  version: number | null;
  variables: readonly string[];
}): Snippet[] {
  const prompt = {
    name,
    ...(version === null ? {} : { version }),
    ...(variables.length > 0
      ? {
          variables: Object.fromEntries(
            variables.map((variable) => [variable, "…"]),
          ),
        }
      : {}),
  };
  const body = JSON.stringify({ model, prompt, messages: [] }, null, 2);
  const indent = (text: string, by: string) => text.replaceAll("\n", `\n${by}`);
  return [
    {
      id: "curl",
      label: "curl",
      code: `curl ${base}/v1/chat/completions \\
  -H "Authorization: Bearer $LLMS_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '${indent(body, "  ")}'`,
    },
    {
      id: "typescript",
      label: "TypeScript",
      code: `const response = await fetch("${base}/v1/chat/completions", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.LLMS_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${indent(body, "  ")}),
});`,
    },
    {
      id: "python",
      label: "Python",
      code: `client.chat.completions.create(
    model=${py(model)},
    messages=[],
    extra_body={"prompt": ${indent(JSON.stringify(prompt, null, 4), "    ")}},
)`,
    },
  ];
}
