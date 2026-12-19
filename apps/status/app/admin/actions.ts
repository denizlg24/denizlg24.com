"use server";
import { statusIncidentEscalateInputSchema } from "@repo/schemas/status";
import { revalidatePath, updateTag } from "next/cache";
import { z } from "zod";
import type { AdminResult } from "@/lib/admin-feedback";
import {
  type Actor,
  audited,
  cancelMaintenance,
  createIncident,
  editIncident,
  escalateIncident,
  forgetSource,
  moveService,
  postIncidentUpdate,
  queueHostCommand,
  refreshSources,
  resetHistory,
  runCloudBackup,
  saveBinding,
  saveGroups,
  saveMaintenance,
  saveServiceConfig,
  scheduleCloudBackup,
  settleIncident,
} from "@/lib/admin-ops";
import { AccessError, requireAdmin, requireSameOrigin } from "@/lib/auth";
import { githubConfig } from "@/lib/github";
import {
  backupCommandInput,
  bindingInput,
  groupsInput,
  historyResetInput,
  incidentEditInput,
  incidentInput,
  maintenanceInput,
  serviceConfigInput,
  serviceMoveInput,
  sourceIdInput,
  updateInput,
} from "@/lib/input";

const operations = z.enum([
  "incident-create",
  "incident-edit",
  "incident-update",
  "incident-acknowledge",
  "incident-resolve",
  "incident-escalate",
  "maintenance-save",
  "maintenance-cancel",
  "backup-run",
  "backup-schedule",
  "dr-command",
  "config-service",
  "config-service-move",
  "config-groups",
  "config-binding",
  "config-source-forget",
  "sources-refresh",
  "history-reset",
]);
export type AdminOperation = z.infer<typeof operations>;

const field = (form: FormData, key: string) => String(form.get(key) ?? "");
const list = (form: FormData, key: string) =>
  form
    .getAll(key)
    .filter((value): value is string => typeof value === "string");
const targetId = (form: FormData) =>
  z.string().min(1).max(160).parse(field(form, "id"));

type Outcome = { message: string; id?: string };

async function perform(
  actor: Actor,
  operation: AdminOperation,
  form: FormData,
): Promise<Outcome> {
  switch (operation) {
    case "incident-create": {
      const incident = await createIncident(
        actor,
        incidentInput.parse({
          title: field(form, "title"),
          text: field(form, "text"),
          serviceIds: list(form, "serviceIds"),
        }),
      );
      return { message: "Incident published", id: incident._id };
    }
    case "incident-edit": {
      await editIncident(
        actor,
        targetId(form),
        incidentEditInput.parse({
          title: field(form, "title"),
          serviceIds: list(form, "serviceIds"),
          cause: field(form, "cause") || undefined,
        }),
      );
      return { message: "Incident saved" };
    }
    case "incident-update": {
      const { id, ...input } = updateInput.parse({
        id: targetId(form),
        text: field(form, "text"),
        visibility: field(form, "visibility"),
        state: field(form, "state"),
      });
      await postIncidentUpdate(actor, id, input);
      return { message: "Update posted" };
    }
    case "incident-acknowledge":
      await settleIncident(actor, targetId(form), "acknowledge");
      return { message: "Acknowledged" };
    case "incident-resolve":
      await settleIncident(actor, targetId(form), "resolve");
      return { message: "Resolved" };
    case "incident-escalate": {
      if (!githubConfig())
        throw new AccessError(503, "Escalation is not configured.");
      const input = statusIncidentEscalateInputSchema.parse({
        title: field(form, "title") || undefined,
        body: field(form, "body"),
        labels: [],
      });
      const result = await escalateIncident(actor, targetId(form), input);
      return {
        message: result.created ? "Issue opened" : "Already escalated",
      };
    }
    case "maintenance-save": {
      const id = z.string().max(160).parse(field(form, "id"));
      const window = await saveMaintenance(
        actor,
        id || null,
        maintenanceInput.parse({
          title: field(form, "title"),
          description: field(form, "description"),
          serviceIds: list(form, "serviceIds"),
          startsAt: `${field(form, "startsAt")}:00.000Z`,
          endsAt: `${field(form, "endsAt")}:00.000Z`,
          repeat: field(form, "repeat") === "weekly" ? "weekly" : null,
        }),
      );
      return {
        message: id ? "Window saved" : "Window scheduled",
        id: window._id,
      };
    }
    case "maintenance-cancel":
      await cancelMaintenance(actor, targetId(form));
      return { message: "Window cancelled" };
    case "backup-run":
      await runCloudBackup(actor, z.uuid().parse(targetId(form)));
      return { message: "Backup started" };
    case "backup-schedule":
      await scheduleCloudBackup(
        actor,
        z.uuid().parse(targetId(form)),
        z.string().trim().min(1).max(100).parse(field(form, "schedule")),
        field(form, "enabled") === "true",
      );
      return { message: "Schedule saved" };
    case "dr-command": {
      const action = field(form, "action");
      const input = backupCommandInput.parse({
        profile: field(form, "profile"),
        job: field(form, "job"),
        action,
        schedule: action === "schedule" ? field(form, "schedule") : null,
        enabled:
          action === "schedule" ? field(form, "enabled") === "true" : null,
      });
      await queueHostCommand(actor, input);
      return { message: action === "run" ? "Run queued" : "Schedule queued" };
    }
    case "config-service": {
      const { id, ...override } = serviceConfigInput.parse({
        id: field(form, "id"),
        visible: field(form, "visible") === "true",
        name: field(form, "name"),
        description: field(form, "description"),
        group: field(form, "group"),
      });
      await saveServiceConfig(actor, id, override);
      return { message: "Service saved" };
    }
    case "config-service-move": {
      const input = serviceMoveInput.parse({
        id: field(form, "id"),
        direction: field(form, "direction"),
      });
      const name = await moveService(actor, input.id, input.direction);
      return { message: `${name} moved ${input.direction}` };
    }
    case "config-groups":
      await saveGroups(actor, groupsInput.parse(list(form, "groups")));
      return { message: "Groups saved" };
    case "config-binding": {
      const id = sourceIdInput.parse(field(form, "id"));
      const kind = field(form, "kind");
      const binding = bindingInput.parse(
        kind === "service"
          ? { kind, serviceId: field(form, "serviceId") }
          : kind === "own"
            ? {
                kind,
                name: field(form, "name"),
                group: field(form, "group"),
                description: field(form, "description"),
              }
            : { kind: "ignore" },
      );
      await saveBinding(actor, id, binding);
      return { message: "Mapping saved" };
    }
    case "config-source-forget":
      await forgetSource(actor, sourceIdInput.parse(field(form, "id")));
      return { message: "Source forgotten" };
    case "sources-refresh": {
      const found = await refreshSources(actor);
      return { message: `${found} source${found === 1 ? "" : "s"} found` };
    }
    case "history-reset": {
      const input = historyResetInput.parse({
        scope: field(form, "scope"),
        confirm: field(form, "confirm"),
      });
      const removed = await resetHistory(actor, input.scope);
      return {
        message: `${removed.toLocaleString()} record${removed === 1 ? "" : "s"} cleared`,
      };
    }
  }
}

function failure(error: unknown): string {
  if (error instanceof AccessError) return error.message;
  if (error instanceof z.ZodError)
    return error.issues[0]?.message ?? "Invalid input";
  if (error instanceof Error && error.message.startsWith("Better Stack"))
    return error.message;
  return "Operation failed; check the audit log before retrying";
}

function duplicateIn(error: unknown, collection: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === 11000 &&
    error.message.includes(collection)
  );
}

export async function adminAction(form: FormData): Promise<AdminResult> {
  let actor: Actor;
  let operation: AdminOperation;
  let mutationId: string;
  try {
    await requireSameOrigin();
    actor = await requireAdmin();
    operation = operations.parse(field(form, "operation"));
    mutationId = z.uuid().parse(field(form, "mutationId"));
  } catch (error) {
    return {
      ok: false,
      message: error instanceof AccessError ? error.message : "Request refused",
    };
  }
  try {
    const outcome = await audited(
      actor,
      operation,
      field(form, "id"),
      () => perform(actor, operation, form),
      `${actor.id}:${mutationId}`,
    );
    updateTag("status-public");
    revalidatePath("/admin", "layout");
    return { ok: true, ...outcome };
  } catch (error) {
    if (duplicateIn(error, "status_audit"))
      return { ok: false, message: "Already submitted; check the audit log" };
    if (duplicateIn(error, "status_commands"))
      return {
        ok: false,
        message: "A command for this job is already pending",
      };
    return { ok: false, message: failure(error) };
  }
}
