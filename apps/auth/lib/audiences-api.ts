import { requestData } from "@repo/cloud-ui/api-client";
import {
  type AudiencePolicy,
  audiencePersonSchema,
  audienceSchema,
  invitationInfoSchema,
  inviteAudienceResultSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";

const root = "/api/audiences";
const appPath = (slug: string) => `${root}/apps/${encodeURIComponent(slug)}`;
export const audiencesApi = {
  list: () => requestData(z.array(audienceSchema), root),
  people: () => requestData(z.array(audiencePersonSchema), `${root}/people`),
  create: (policy: AudiencePolicy) =>
    requestData(audienceSchema, root, { method: "POST", body: policy }),
  update: (id: string, version: number, policy: AudiencePolicy) =>
    requestData(z.unknown(), `${root}/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: { ...policy, version },
    }),
  remove: (id: string) =>
    requestData(z.unknown(), `${root}/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  assign: (slug: string, audienceId: string | null) =>
    requestData(z.unknown(), appPath(slug), {
      method: "PUT",
      body: { audienceId },
    }),
  invite: (
    slug: string,
    body: { email: string; clientId: string; destination: string },
  ) =>
    requestData(inviteAudienceResultSchema, `${appPath(slug)}/invitations`, {
      method: "POST",
      body,
    }),
  cancel: (slug: string, id: string) =>
    requestData(
      z.unknown(),
      `${appPath(slug)}/invitations/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  preview: (token: string) =>
    requestData(invitationInfoSchema, "/api/public/invitations/preview", {
      method: "POST",
      body: { token },
    }),
  accept: (token: string, password: string) =>
    requestData(invitationInfoSchema, "/api/public/invitations/accept", {
      method: "POST",
      body: { token, password },
    }),
};

export function invitationUrl(token: string) {
  return new URL(`/invite/${token}`, window.location.origin).href;
}
