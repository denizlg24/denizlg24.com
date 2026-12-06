"use client";

import { errorMessage, isApiError } from "@repo/cloud-ui/api-error";
import {
  type PlatformErrorDetail,
  type ResourceGroup,
  resourceTypeProvider,
} from "@repo/schemas/platform";
import { Layers } from "lucide-react";
import type { ComboboxOption } from "@/components/console/combobox";
import { KindIcon } from "@/components/console/glyphs";
import { CREATABLE_TYPES, CREATE_LABEL } from "@/lib/console/create-model";
import { kindOf, PROVIDER_LABEL } from "@/lib/console/kinds";

export const GROUP_TYPE = "group";

export function typeOptions(): ComboboxOption[] {
  return [
    ...CREATABLE_TYPES.map((type) => ({
      value: type,
      label: CREATE_LABEL[type],
      keywords: [type],
      group: PROVIDER_LABEL[resourceTypeProvider(type)],
      icon: <KindIcon kind={kindOf(type)} />,
    })),
    {
      value: GROUP_TYPE,
      label: "Resource group",
      keywords: ["group"],
      group: "Platform",
      icon: <Layers />,
    },
  ];
}

export function groupOptions(
  groups: readonly ResourceGroup[],
): ComboboxOption[] {
  return [...groups]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((group) => ({
      value: group.name,
      label: group.name,
      keywords: Object.values(group.tags),
      hint: group.tags.stage,
    }));
}

/** The structured error a failed write or operation carries. */
export function ErrorDetail({ error }: { error: PlatformErrorDetail }) {
  return (
    <div role="alert" className="flex flex-col gap-1 text-xs">
      <p className="break-words text-status-critical">
        <span className="font-mono">{error.code}</span> {error.message}
      </p>
      {error.details?.map((detail) => (
        <p
          key={`${detail.code}-${detail.message}`}
          className="break-words pl-3 text-muted-foreground"
        >
          <span className="font-mono">{detail.code}</span> {detail.message}
        </p>
      ))}
    </div>
  );
}

export function detailOf(error: unknown): PlatformErrorDetail {
  return {
    code: isApiError(error) ? error.code : "REQUEST_FAILED",
    message: errorMessage(error),
  };
}
