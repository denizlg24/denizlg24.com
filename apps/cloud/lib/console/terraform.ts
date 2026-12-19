import type { ResourceType, Tags } from "@repo/schemas/platform";
import { type Attribute, hclBlock } from "dz/terraform/hcl";
import {
  GROUP_TF_TYPE,
  terraformAttributes,
  terraformTypeFor,
} from "dz/terraform/mapping";

function label(name: string): string {
  const text = name.replace(/[^a-z0-9_]/gi, "_").toLowerCase();
  return /^[a-z_]/.test(text) ? text : `r_${text}`;
}

/**
 * The one `resource` block `dz group export --format tf` would write for this
 * resource, using the same mapping and HCL writer. The group is a literal
 * name rather than a reference, since the group's own block is not in view.
 * Null for a type the Terraform provider does not have.
 */
export function resourceHcl(input: {
  type: ResourceType;
  group: string;
  name: string;
  tags: Readonly<Tags>;
  properties: Record<string, unknown>;
}): string | null {
  const mapping = terraformTypeFor(input.type);
  if (!mapping) return null;
  const attributes: Record<string, Attribute> = {
    ...(mapping.named ? { name: input.name } : {}),
    group: input.group,
  };
  if (Object.keys(input.tags).length > 0) attributes.tags = { ...input.tags };
  Object.assign(attributes, terraformAttributes(input.type, input.properties));
  return hclBlock(
    `resource "${mapping.tfType}" "${label(input.name || "new")}"`,
    attributes,
  );
}

/** The group's own block, as the export writes it. */
export function groupHcl(name: string, tags: Readonly<Tags>): string {
  return hclBlock(`resource "${GROUP_TF_TYPE}" "${label(name || "new")}"`, {
    name,
    ...(Object.keys(tags).length > 0 ? { tags: { ...tags } } : {}),
  });
}
