import { requestData } from "@repo/cloud-ui/api-client";
import {
  type DirectoryActivity,
  type DirectoryRevoked,
  type DirectoryUser,
  type DirectoryUserDetail,
  directoryActivitySchema,
  directoryRevokedSchema,
  directoryUserDetailSchema,
  directoryUserSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";

const root = "/api/directory";
const userPath = (userId: string, suffix = "") =>
  `${root}/${encodeURIComponent(userId)}${suffix}`;

export const ACTIVITY_PAGE = 100;

export const directoryApi = {
  list: (): Promise<DirectoryUser[]> =>
    requestData(z.array(directoryUserSchema), root),
  detail: (userId: string): Promise<DirectoryUserDetail> =>
    requestData(directoryUserDetailSchema, userPath(userId)),
  /** Sessions started, newest first; `before` pages back from an ISO time. */
  activity: (query: {
    limit?: number;
    before?: string;
  }): Promise<DirectoryActivity[]> =>
    requestData(z.array(directoryActivitySchema), `${root}/activity`, {
      query: { limit: query.limit ?? ACTIVITY_PAGE, before: query.before },
    }),
  /** Every session of the account except the caller's own. */
  revokeSessions: (userId: string): Promise<DirectoryRevoked> =>
    requestData(directoryRevokedSchema, userPath(userId, "/sessions"), {
      method: "DELETE",
    }),
  revokeSession: (
    userId: string,
    sessionId: string,
  ): Promise<DirectoryRevoked> =>
    requestData(
      directoryRevokedSchema,
      userPath(userId, `/sessions/${encodeURIComponent(sessionId)}`),
      { method: "DELETE" },
    ),
  revokeGrant: (userId: string, clientId: string): Promise<DirectoryRevoked> =>
    requestData(
      directoryRevokedSchema,
      userPath(userId, `/grants/${encodeURIComponent(clientId)}`),
      { method: "DELETE" },
    ),
};
