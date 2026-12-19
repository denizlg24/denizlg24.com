import type {
  OAuthClientCredentials,
  OAuthClientSummary,
  UpdateOAuthClientInput,
} from "@repo/schemas/cloud";
import { api } from "./api";
import { tenantsApi } from "./tenants-api";

/** Whose client it is: the owner's own (first-party) or an app's. */
export type ClientScope =
  | { kind: "first-party" }
  | { kind: "app"; slug: string };

interface ScopedClientApi {
  update: (
    clientId: string,
    input: UpdateOAuthClientInput,
  ) => Promise<OAuthClientSummary>;
  rotate: (clientId: string) => Promise<OAuthClientCredentials>;
  remove: (clientId: string) => Promise<void>;
}

export function clientApi(scope: ClientScope): ScopedClientApi {
  if (scope.kind === "first-party") {
    return {
      update: api.updateClient,
      rotate: api.rotateClientSecret,
      remove: api.deleteClient,
    };
  }
  return {
    update: (clientId, input) =>
      tenantsApi.updateClient(scope.slug, clientId, input),
    rotate: (clientId) => tenantsApi.rotateClientSecret(scope.slug, clientId),
    remove: (clientId) => tenantsApi.deleteClient(scope.slug, clientId),
  };
}

/** First-party clients reach "resources"; an app's reach its own "APIs". */
export function resourceNounOf(scope: ClientScope): string {
  return scope.kind === "first-party" ? "resource" : "API";
}
