"use client";

import { errorMessage, isApiError } from "@repo/cloud-ui/api-error";
import { usePoll } from "@repo/cloud-ui/use-poll";
import { Combobox } from "@repo/console/combobox";
import { ConsolePage, ConsoleSection, ConsoleTitle } from "@repo/console/page";
import { ChoiceGroup } from "@repo/console/settings";
import {
  createTenantInputSchema,
  type TenantMfaPolicy,
  type TenantSignupPolicy,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { Switch } from "@repo/ui/switch";
import { ChevronDown, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";
import {
  appHref,
  SIGNUP_DETAIL,
  SIGNUP_LABELS,
  slugFrom,
  TENANT_MFA_LABELS,
  URL_FIELDS,
  urlOrNull,
} from "@/components/app-parts";
import { OwnerOnly } from "@/components/gates";
import { LogoField } from "@/components/logo-field";
import { Field } from "@/components/parts";
import { audiencesApi } from "@/lib/audiences-api";
import { tenantsApi } from "@/lib/tenants-api";

const CRUMBS = [{ href: "/apps", label: "Apps" }];

type UrlKey = (typeof URL_FIELDS)[number]["key"];
type IssueKey = "name" | "slug" | "logoUrl" | UrlKey;

const MESSAGES: Record<IssueKey, string> = {
  name: "1–80 characters",
  slug: "Lowercase letters, digits and dashes; 1–40 characters",
  logoUrl: "PNG, JPEG or WebP",
  homepageUrl: "A full https:// address",
  privacyUrl: "A full https:// address",
  termsUrl: "A full https:// address",
};

function isIssueKey(key: PropertyKey | undefined): key is IssueKey {
  return typeof key === "string" && key in MESSAGES;
}

function NewApp() {
  const router = useRouter();
  const audiences = usePoll(audiencesApi.list, null);
  const nameId = useId();
  const slugId = useId();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState<string | null>(null);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [urls, setUrls] = useState<Record<UrlKey, string>>({
    homepageUrl: "",
    privacyUrl: "",
    termsUrl: "",
  });
  const [audienceId, setAudienceId] = useState<string | null>(null);
  const [signup, setSignup] = useState<TenantSignupPolicy>("closed");
  const [mfa, setMfa] = useState<TenantMfaPolicy>("optional");
  const [verified, setVerified] = useState(true);
  const [touched, setTouched] = useState(false);
  const [taken, setTaken] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const effectiveSlug = slug ?? slugFrom(name);
  const parsed = createTenantInputSchema.safeParse({
    slug: effectiveSlug,
    name,
    logoUrl,
    homepageUrl: urlOrNull(urls.homepageUrl),
    privacyUrl: urlOrNull(urls.privacyUrl),
    termsUrl: urlOrNull(urls.termsUrl),
    audienceId,
    signup,
    mfa,
    requireVerifiedEmail: verified,
  });
  const issues: Partial<Record<IssueKey, string>> = {};
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (isIssueKey(key))
        issues[key] ??=
          issue.message === "Reserved" ? "Reserved" : MESSAGES[key];
    }
  }
  if (taken === effectiveSlug) issues.slug = "Another app uses this slug";
  const show = (key: IssueKey, dirty: boolean) =>
    touched || dirty ? issues[key] : undefined;
  const audience = audiences.data?.find((entry) => entry.id === audienceId);

  const submit = async () => {
    setTouched(true);
    if (!parsed.success || issues.slug) return;
    setPending(true);
    setFailure(null);
    try {
      const created = await tenantsApi.create(parsed.data);
      toast.success(`${created.name} created`);
      router.push(appHref(created.slug));
    } catch (error) {
      if (isApiError(error) && error.status === 409) setTaken(effectiveSlug);
      else setFailure(errorMessage(error));
      setPending(false);
    }
  };

  return (
    <ConsolePage width="narrow" className="gap-8">
      <ConsoleTitle crumbs={CRUMBS} title="New app" />
      <form
        noValidate
        className="flex max-w-2xl flex-col gap-10"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <ConsoleSection label="Profile">
          <div className="grid gap-x-6 md:grid-cols-2">
            <Field
              label="Name"
              htmlFor={nameId}
              reserve
              error={show("name", name !== "")}
            >
              <Input
                id={nameId}
                autoFocus
                maxLength={80}
                autoComplete="off"
                placeholder="Acme"
                value={name}
                aria-invalid={show("name", name !== "") ? true : undefined}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field
              label="Slug"
              htmlFor={slugId}
              reserve
              error={show("slug", slug !== null || name !== "")}
              hint="Permanent"
            >
              <Input
                id={slugId}
                maxLength={40}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                className="font-mono md:text-xs"
                value={effectiveSlug}
                aria-invalid={
                  show("slug", slug !== null || name !== "") ? true : undefined
                }
                onChange={(event) => setSlug(event.target.value)}
              />
            </Field>
          </div>
          <Field label="Logo">
            <LogoField
              name={name}
              logoUrl={logoUrl}
              onChange={(next) => setLogoUrl(next)}
            />
          </Field>
          {URL_FIELDS.map((field) => (
            <Field
              key={field.key}
              label={field.label}
              htmlFor={`${nameId}-${field.key}`}
              reserve
              error={show(field.key, urls[field.key] !== "")}
              hint={field.detail}
            >
              <Input
                id={`${nameId}-${field.key}`}
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://"
                className="font-mono md:text-xs"
                value={urls[field.key]}
                aria-invalid={
                  show(field.key, urls[field.key] !== "") ? true : undefined
                }
                onChange={(event) =>
                  setUrls((current) => ({
                    ...current,
                    [field.key]: event.target.value,
                  }))
                }
              />
            </Field>
          ))}
        </ConsoleSection>
        <ConsoleSection label="Sign-in rules">
          <div className="flex flex-col gap-5">
            <Field
              label="Audience"
              hint={
                audience
                  ? `${audience.name} sets who may sign in and the two-factor rule`
                  : "Optional: share an allowlist across apps"
              }
            >
              <Combobox
                options={(audiences.data ?? []).map((entry) => ({
                  value: entry.id,
                  label: entry.name,
                  hint:
                    entry.access === "open"
                      ? "any account"
                      : `${entry.emails.length}`,
                }))}
                value={audienceId ? [audienceId] : []}
                onChange={(next) => setAudienceId(next[0] ?? null)}
                placeholder="Search audiences"
                emptyLabel={audiences.error ?? "No audiences"}
                trigger={
                  <Button type="button" variant="outline" className="w-fit">
                    {audience?.name ?? "App's own rules"}
                    <ChevronDown className="opacity-60" />
                  </Button>
                }
              />
            </Field>
            <Field label="New accounts" hint={SIGNUP_DETAIL[signup]}>
              <ChoiceGroup
                name="signup"
                label="New accounts"
                value={signup}
                onChange={setSignup}
                options={(["closed", "invite", "open"] as const).map(
                  (value) => ({
                    value,
                    label: SIGNUP_LABELS[value],
                  }),
                )}
              />
            </Field>
            {audienceId ? null : (
              <Field label="Two-factor">
                <ChoiceGroup
                  name="mfa"
                  label="Two-factor"
                  value={mfa}
                  onChange={setMfa}
                  options={(["optional", "required"] as const).map((value) => ({
                    value,
                    label: TENANT_MFA_LABELS[value],
                  }))}
                />
              </Field>
            )}
            <label
              htmlFor={`${nameId}-verified`}
              className="flex items-center gap-3 text-[13px] text-accent-strong"
            >
              <Switch
                id={`${nameId}-verified`}
                checked={verified}
                onCheckedChange={setVerified}
              />
              Require a verified email
            </label>
          </div>
        </ConsoleSection>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : null}
            Create app
          </Button>
          {failure ? (
            <p role="alert" className="text-xs text-status-critical">
              {failure}
            </p>
          ) : null}
        </div>
      </form>
    </ConsolePage>
  );
}

export default function NewAppPage() {
  return (
    <OwnerOnly title="New app">
      <NewApp />
    </OwnerOnly>
  );
}
