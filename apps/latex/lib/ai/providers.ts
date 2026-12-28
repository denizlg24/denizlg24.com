export const CREDENTIAL_PROVIDERS = [
  "gateway",
  "anthropic",
  "openai",
  "google",
  "mistral",
  "deepseek",
] as const;
export type CredentialProvider = (typeof CREDENTIAL_PROVIDERS)[number];
export type ModelProvider = Exclude<CredentialProvider, "gateway">;

export interface ProviderInfo {
  id: CredentialProvider;
  name: string;
  /** Where the person makes the key. */
  keysUrl: string;
  /** What to do on that page. */
  steps: string[];
  /** The beginning of a key, shown as the shape to look for. */
  shape: string;
  pattern: RegExp;
}

export const PROVIDERS: readonly ProviderInfo[] = [
  {
    id: "gateway",
    name: "Vercel AI Gateway",
    keysUrl:
      "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys",
    steps: [
      "Choose Create key and give it a name.",
      "Set a budget on it if you want a ceiling.",
      "Copy the key. Vercel shows it once.",
    ],
    shape: "vck_…",
    pattern: /^vck_[A-Za-z0-9_-]{16,}$/,
  },
  {
    id: "anthropic",
    name: "Anthropic",
    keysUrl: "https://platform.claude.com/settings/keys",
    steps: ["Choose Create Key.", "Copy it. Anthropic shows it once."],
    shape: "sk-ant-…",
    pattern: /^sk-ant-[A-Za-z0-9_-]{20,}$/,
  },
  {
    id: "openai",
    name: "OpenAI",
    keysUrl: "https://platform.openai.com/api-keys",
    steps: ["Choose Create new secret key.", "Copy it. OpenAI shows it once."],
    shape: "sk-proj-…",
    pattern:
      /^sk-(?:(?:proj|svcacct|admin|None)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{48})$/,
  },
  {
    id: "google",
    name: "Google AI Studio",
    keysUrl: "https://aistudio.google.com/apikey",
    steps: ["Choose Create API key.", "Pick a project, then copy the key."],
    shape: "AIza…",
    pattern: /^(?:AIza|AQ\.)[A-Za-z0-9_-]{20,}$/,
  },
  {
    id: "mistral",
    name: "Mistral",
    keysUrl: "https://console.mistral.ai/api-keys",
    steps: ["Choose Create new key.", "Copy it. Mistral shows it once."],
    shape: "32 letters and digits",
    pattern: /^[A-Za-z0-9]{32}$/,
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    keysUrl: "https://platform.deepseek.com/api_keys",
    steps: ["Choose Create new API key.", "Copy it. DeepSeek shows it once."],
    shape: "sk-…",
    pattern: /^sk-[a-f0-9]{32}$/,
  },
];

export function providerInfo(id: CredentialProvider): ProviderInfo {
  const info = PROVIDERS.find((provider) => provider.id === id);
  if (!info) throw new Error(`Unknown provider ${id}`);
  return info;
}

export const isCredentialProvider = (
  value: string,
): value is CredentialProvider =>
  (CREDENTIAL_PROVIDERS as readonly string[]).includes(value);

/** Whose key this looks like, most particular shape first. */
export function recognizeKey(key: string): CredentialProvider | null {
  const order: CredentialProvider[] = [
    "gateway",
    "anthropic",
    "google",
    "deepseek",
    "openai",
    "mistral",
  ];
  return order.find((id) => providerInfo(id).pattern.test(key)) ?? null;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: ModelProvider;
  /** US dollars per million tokens. */
  input: number | null;
  output: number | null;
  context: number;
}

export interface CredentialStatus {
  provider: CredentialProvider;
  hint: string;
  checkedAt: string;
  refusal: string | null;
}

export interface AiStatus {
  credentials: CredentialStatus[];
  /** Providers whose own key can be used without a Vercel key beside it. */
  direct: boolean;
  models: ModelInfo[];
  /** Our own models, or null where they are not offered. */
  credits: CreditsStatus | null;
}

/** What a request names instead of a model to have ours answer it. */
export const CREDITS = "credits";

export interface CreditsStatus {
  balance: number;
  /** The model behind each job. */
  assistant: string;
  completions: string;
}
