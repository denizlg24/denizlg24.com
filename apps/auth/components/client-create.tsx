"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { ChoiceGroup } from "@repo/console/settings";
import {
  type CreateOAuthClientInput,
  createOAuthClientInputSchema,
  type OAuthResourceSummary,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { Loader2 } from "lucide-react";
import { useId, useState } from "react";
import {
  RedirectListEditor,
  ResourceSelect,
  redirectRefusal,
} from "./client-parts";
import { Field } from "./parts";

type Kind = CreateOAuthClientInput["kind"];

interface KindChoice {
  value: Kind;
  label: string;
  detail: string;
}

export const FIRST_PARTY_KINDS: readonly KindChoice[] = [
  {
    value: "service",
    label: "Service",
    detail: "Acts as you with a secret, nobody signing in.",
  },
  {
    value: "web",
    label: "Web app",
    detail: "Signs people in and keeps a secret on its server.",
  },
  {
    value: "native",
    label: "Native app",
    detail: "Installed app: no secret, PKCE, loopback redirects.",
  },
];

export const APP_KINDS: readonly KindChoice[] = [
  {
    value: "web",
    label: "Web app",
    detail: "A site with a server; keeps a secret.",
  },
  {
    value: "native",
    label: "Native app",
    detail: "Installed or browser-only: no secret, PKCE.",
  },
  {
    value: "service",
    label: "Service",
    detail: "A server calling the app's APIs as itself.",
  },
];

const NATIVE_SUGGESTION = "http://127.0.0.1/callback";

function candidate(
  kind: Kind,
  name: string,
  redirectUris: string[],
  resources: string[],
) {
  return kind === "service"
    ? { kind, name, resources }
    : { kind, name, redirectUris, resources };
}

function redirectsIssue(kind: Kind, uris: readonly string[]): string | null {
  if (kind === "service") return null;
  for (const uri of uris) {
    const refusal = redirectRefusal(uri, kind);
    if (refusal) return `${refusal}: ${uri}`;
  }
  return null;
}

type Issues = Partial<Record<"name" | "redirectUris" | "resources", string>>;

const MESSAGES: Record<keyof Issues, string> = {
  name: "1–100 characters",
  redirectUris: "Add at least one full URL",
  resources: "Choose at least one",
};

function issuesOf(input: unknown): {
  issues: Issues;
  value: CreateOAuthClientInput | null;
} {
  const parsed = createOAuthClientInputSchema.safeParse(input);
  if (parsed.success) return { issues: {}, value: parsed.data };
  const issues: Issues = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path[0];
    if (key === "name" || key === "redirectUris" || key === "resources") {
      issues[key] ??= MESSAGES[key];
    }
  }
  return { issues, value: null };
}

/**
 * Create a client as a page: kind, name, redirects and resources, validated
 * against the same schema the API applies as you type.
 */
export function ClientCreateForm({
  kinds,
  resources,
  resourceNoun,
  onCreate,
}: {
  kinds: readonly KindChoice[];
  resources: readonly OAuthResourceSummary[];
  resourceNoun: string;
  onCreate: (input: CreateOAuthClientInput) => Promise<void>;
}) {
  const nameId = useId();
  const [kind, setKind] = useState<Kind>(kinds[0]?.value ?? "web");
  const [name, setName] = useState("");
  const [redirectUris, setRedirectUris] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>(() => {
    const [only] = resources;
    return resources.length === 1 && only ? [only.identifier] : [];
  });
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const parsed = issuesOf(candidate(kind, name, redirectUris, selected));
  const listIssue = redirectsIssue(kind, redirectUris);
  const issues: Issues = listIssue
    ? { ...parsed.issues, redirectUris: listIssue }
    : parsed.issues;
  const value = listIssue ? null : parsed.value;
  const show = (key: keyof Issues, dirty: boolean) =>
    touched || dirty ? issues[key] : undefined;
  const detail = kinds.find((choice) => choice.value === kind)?.detail;

  const submit = async () => {
    setTouched(true);
    if (!value) return;
    setPending(true);
    setFailure(null);
    try {
      await onCreate(value);
    } catch (error) {
      setFailure(errorMessage(error));
      setPending(false);
    }
  };

  return (
    <form
      noValidate
      className="flex max-w-2xl flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field label="Kind" hint={detail}>
        <ChoiceGroup
          name="kind"
          label="Kind"
          value={kind}
          onChange={setKind}
          options={kinds.map((choice) => ({
            value: choice.value,
            label: choice.label,
          }))}
        />
      </Field>
      <Field
        label="Name"
        htmlFor={nameId}
        reserve
        error={show("name", name !== "")}
        hint="Shown on the consent screen and in connected apps"
      >
        <Input
          id={nameId}
          value={name}
          maxLength={100}
          autoComplete="off"
          autoFocus
          placeholder={kind === "service" ? "nightly-sync" : "Marketing site"}
          aria-invalid={show("name", name !== "") ? true : undefined}
          onChange={(event) => {
            setFailure(null);
            setName(event.target.value);
          }}
        />
      </Field>
      {kind !== "service" ? (
        <Field
          label="Redirect URIs"
          error={show("redirectUris", listIssue !== null)}
          reserve
        >
          <RedirectListEditor
            kind={kind}
            uris={redirectUris}
            invalid={Boolean(show("redirectUris", false))}
            suggestion={kind === "native" ? NATIVE_SUGGESTION : undefined}
            onAdd={(uri) => setRedirectUris((current) => [...current, uri])}
            onRemove={(uri) =>
              setRedirectUris((current) =>
                current.filter((entry) => entry !== uri),
              )
            }
          />
        </Field>
      ) : null}
      <Field
        label={`${resourceNoun[0]?.toUpperCase() ?? ""}${resourceNoun.slice(1)}s`}
        error={show("resources", false)}
        reserve
      >
        <ResourceSelect
          resources={resources}
          value={selected}
          noun={resourceNoun}
          invalid={Boolean(show("resources", false))}
          onChange={setSelected}
        />
      </Field>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          Create client
        </Button>
        {failure ? (
          <p role="alert" className="text-xs text-status-critical">
            {failure}
          </p>
        ) : null}
      </div>
    </form>
  );
}
