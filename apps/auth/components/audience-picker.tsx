"use client";
import { usePoll } from "@repo/cloud-ui/use-poll";
import { OptionSelect } from "@repo/ui/option-select";
import { audiencesApi } from "@/lib/audiences-api";
import { LoadError, SectionSkeleton } from "./account-parts";
import { FormField } from "./tenant-profile-fields";

export function AudiencePicker({
  id,
  value,
  onChange,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const {
    data,
    error,
    loading,
    reload: loadAudiences,
  } = usePoll(audiencesApi.list, null);
  if (error) return <LoadError message={error} onRetry={loadAudiences} />;
  if (!data && loading) return <SectionSkeleton rows={1} />;
  return (
    <FormField id={id} label="Audience">
      <OptionSelect
        id={id}
        size="default"
        className="min-w-56 text-sm"
        value={value || null}
        disabled={disabled}
        onValueChange={(next) => onChange(next ?? "")}
        emptyLabel="App’s own sign-in rules"
        options={(data ?? []).map((a) => ({ value: a.id, label: a.name }))}
      />
    </FormField>
  );
}
