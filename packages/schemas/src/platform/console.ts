import { z } from "zod";

import {
  execColsSchema,
  execCommandSchema,
  execRowsSchema,
} from "../cloud/container-exec";
import { platformDateTimeSchema } from "./common";
import { resourceParamsSchema } from "./requests";

/** The one subprotocol the console socket speaks; the ticket rides beside it. */
export const CONSOLE_SUBPROTOCOL = "platform-console.v1";
export const CONSOLE_TICKET_SUBPROTOCOL_PREFIX = "ticket.";
export const CONSOLE_TICKET_TTL_SECONDS = 30;

export const consoleTicketRequestSchema = z.object({
  /** A specific deployment's container; defaults to the live production one. */
  deploymentId: z.uuid().optional(),
  command: execCommandSchema.optional(),
  cols: execColsSchema.optional(),
  rows: execRowsSchema.optional(),
});
export type ConsoleTicketRequest = z.infer<typeof consoleTicketRequestSchema>;

export const consoleTicketSchema = z.object({
  /** Opaque and single use; never put it in a URL. */
  ticket: z.string().min(1),
  wsUrl: z.string(),
  expiresAt: platformDateTimeSchema,
  containerId: z.string(),
  deploymentId: z.uuid(),
});
export type ConsoleTicket = z.infer<typeof consoleTicketSchema>;

export const siteDeploymentParamsSchema = resourceParamsSchema.extend({
  deploymentId: z.uuid(),
});

export const runtimeLogsQuerySchema = z.object({
  /** Defaults to the live production deployment. */
  deploymentId: z.uuid().optional(),
  tail: z.coerce.number().int().min(0).max(5_000).default(500),
});
export type RuntimeLogsQuery = z.infer<typeof runtimeLogsQuerySchema>;

export const SCREENSHOT_CONTENT_TYPE = "image/webp";

export const deploymentScreenshotSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  capturedAt: platformDateTimeSchema,
});
export type DeploymentScreenshot = z.infer<typeof deploymentScreenshotSchema>;
