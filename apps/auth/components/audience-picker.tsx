"use client";
import { usePoll } from "@repo/cloud-ui/use-poll";
import { NativeSelect } from "@repo/ui/native-select";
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
      <NativeSelect
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">App’s own sign-in rules</option>
        {data?.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </NativeSelect>
    </FormField>
  );
}
