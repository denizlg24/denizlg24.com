import type {
  ParsedResourceId,
  PlatformCaller,
  PropertiesInput,
  ResourceProvider as ProviderNamespace,
  ProvisioningState,
  ResourceType,
  SettingsInput,
  Tags,
} from "@repo/schemas/platform";

import type { Database } from "../db";
import type { Executor } from "./executor";

export type ProviderVerb = "put" | "patch" | "delete" | "purge";

/** What a provider applies: the registry row's `properties` and `tags`. */
export interface ProviderState {
  properties: Record<string, unknown>;
  tags: Tags;
  /**
   * Write-only companion of a create: the child settings document to store
   * with the resource. Never part of `properties` and never read back.
   */
  settings?: SettingsInput["values"];
}

/** The identifier of the typed row that backs a registry row. */
export interface Backing {
  type: string;
  id: string;
}

/** The live registry row a request is about, as a provider needs to see it. */
export interface ProviderCurrent extends ProviderState {
  /** The registry row's own id, for edges and joins the provider owns. */
  rowId: string;
  physicalName: string | null;
  provisioningState: ProvisioningState;
  backing: Backing | null;
  /** Soft-deleted: awaiting recovery or purge. */
  deleted: boolean;
}

export interface ProviderRequest {
  verb: ProviderVerb;
  id: ParsedResourceId;
  current: ProviderCurrent | null;
  /** As sent: PUT and PATCH both shallow-merge these over `current`. */
  properties: PropertiesInput | undefined;
  tags: Tags | undefined;
  /** Only a create of a site may carry one; see `WriteInput.settings`. */
  settings?: SettingsInput;
}

export interface ProviderPlan {
  /** `async` answers 202 with an operation; `sync` finishes inside the request. */
  execution: "sync" | "async";
  /** The caller must repeat the resource name as `?confirm=` to run a delete. */
  confirmation: boolean;
  /** Days a delete leaves the resource recoverable; null deletes it outright. */
  retentionDays: number | null;
  /** Valid but probably unintended; what-if shows them, the write ignores them. */
  warnings?: string[];
}

export interface ProviderContext {
  db: Database;
  caller: PlatformCaller;
  operationId: string;
}

export type ApplyAction = "create" | "modify" | "delete" | "purge";

export interface ApplyStep {
  action: ApplyAction;
  id: ParsedResourceId;
  /** The row as it stands: a placeholder in `Creating` for a create. */
  current: ProviderCurrent | null;
  /** Null for a delete or purge. */
  desired: ProviderState | null;
}

export interface ApplyResult {
  /** Set by a create that provisioned a backing row; kept for every later step. */
  backing: Backing | null;
}

/** What actually exists after an apply, the source of the row's final state. */
export interface ObservedState {
  properties: Record<string, unknown>;
  physicalName: string | null;
}

/**
 * One provider owns one namespace of resource types. The pipeline drives it in
 * a fixed order: `validate` and `plan` are pure decisions (what-if stops
 * there), `apply` does the work, and `readBack` reports what exists now so the
 * registry stores observed state rather than what was asked for.
 */
export interface PlatformProvider {
  readonly namespace: ProviderNamespace;
  readonly types: readonly ResourceType[];
  /**
   * Normalises a request into the full desired state, or null for a delete or
   * purge. Throws `ValidationError` for input the provider will never accept.
   */
  validate(request: ProviderRequest): ProviderState | null;
  /** Refuses what the current environment cannot do; reads, never writes. */
  plan(
    executor: Executor,
    request: ProviderRequest,
    desired: ProviderState | null,
  ): Promise<ProviderPlan>;
  apply(context: ProviderContext, step: ApplyStep): Promise<ApplyResult>;
  readBack(
    context: ProviderContext,
    step: {
      id: ParsedResourceId;
      current: ProviderCurrent | null;
      backing: Backing | null;
    },
  ): Promise<ObservedState | null>;
}

export interface ProviderRegistry {
  forType(type: ResourceType): PlatformProvider | undefined;
}

export function createProviderRegistry(
  providers: readonly PlatformProvider[],
): ProviderRegistry {
  const byType = new Map<ResourceType, PlatformProvider>();
  for (const provider of providers) {
    for (const type of provider.types) {
      if (byType.has(type)) {
        throw new Error(`Resource type ${type} has two providers`);
      }
      byType.set(type, provider);
    }
  }
  return { forType: (type) => byType.get(type) };
}
