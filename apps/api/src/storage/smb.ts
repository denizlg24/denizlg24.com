import {
  type AuthVariables,
  type Database,
  issueSmbCredential,
  listAllSmbCredentials,
  listSmbCredentials,
  type RevokedSmbCredential,
  reconcileSmbAccess,
  requireSession,
  revokeAnySmbCredential,
  revokeSmbCredential,
  SMB_MAX_CREDENTIALS_PER_USER,
  SmbCredentialError,
  type SmbHostAccounts,
  type SmbProvisioner,
  type SmbSessionsReader,
  type StorageService,
} from "@repo/cloud-core";
import {
  createSmbCredentialInputSchema,
  type SmbServer,
} from "@repo/schemas/cloud";
import { type Context, Hono } from "hono";
import { z } from "zod";

export interface SmbOptions {
  /** The server name clients connect to; null when drives are not offered. */
  host: string | null;
  provisioner: SmbProvisioner;
  sessions: SmbSessionsReader;
  /** Revokes whatever Samba still accepts that the database no longer allows. */
  reconcile(): Promise<void>;
}

const HOST_NAME = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

export function smbServerHost(
  env: Record<string, string | undefined>,
): string | null {
  const host = env.SMB_SERVER_HOST?.trim();
  if (!host) return null;
  if (!HOST_NAME.test(host)) {
    throw new Error("SMB_SERVER_HOST must be a bare host name or address");
  }
  return host;
}

export function smbServer(host: string | null): SmbServer {
  const shares = [
    { id: "personal", name: "Personal" },
    { id: "shared", name: "Shared" },
  ] as const;
  return {
    available: host !== null,
    host,
    maxDevices: SMB_MAX_CREDENTIALS_PER_USER,
    shares: host
      ? shares.map((share) => ({
          ...share,
          smbUrl: `smb://${host}/${share.name}`,
          uncPath: `\\\\${host}\\${share.name}`,
        }))
      : [],
  };
}

/** Consecutive failed sweeps before the owner is told. */
const SWEEP_FAILURES_BEFORE_ALERT = 3;

export interface SmbSweepAlerts {
  /** Once per streak of failures. */
  failing(): Promise<void>;
  recovered(): Promise<void>;
}

/**
 * The periodic half of revocation: bans, deletions and expiries that did not
 * pass through a route, and revocations the host missed. Calls share one run
 * in flight and queue at most one more, so a change made during a sweep is
 * still picked up by the time the caller's promise resolves.
 */
export function createSmbAccessSweep(
  db: Database,
  host: SmbHostAccounts,
  sessions: SmbSessionsReader,
  alerts?: SmbSweepAlerts,
): () => Promise<void> {
  let running: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  let failures = 0;

  const sweep = async (): Promise<void> => {
    try {
      await reconcileSmbAccess(db, host);
      // Listing is what persists last sign-in times.
      await listAllSmbCredentials(db, sessions);
      const alerted = failures >= SWEEP_FAILURES_BEFORE_ALERT;
      failures = 0;
      if (alerted) await alerts?.recovered().catch(console.error);
    } catch (error) {
      failures += 1;
      if (failures === 1) console.error("SMB access sweep failed", error);
      if (failures === SWEEP_FAILURES_BEFORE_ALERT) {
        await alerts?.failing().catch(console.error);
      }
    }
  };
  const start = (): Promise<void> => {
    running = sweep().finally(() => {
      running = null;
    });
    return running;
  };

  return () => {
    if (!running) return start();
    queued ??= running.then(() => {
      queued = null;
      return start();
    });
    return queued;
  };
}

function failure(code: string, message: string) {
  return { error: { code, message } };
}

export function smbRoutes(options: {
  db: Database;
  storage: Pick<StorageService, "roots">;
  smb?: SmbOptions;
  /** Records a superuser revoking a device in the activity log. */
  audit?: (
    context: Context<{ Variables: AuthVariables }>,
    revoked: RevokedSmbCredential & { id: string },
  ) => void;
}) {
  const { db, smb, storage } = options;
  const routes = new Hono<{ Variables: AuthVariables }>();
  const unavailable = failure(
    "SMB_UNAVAILABLE",
    "Network drives are not enabled on this server",
  );

  // A device credential grants a user's whole storage, so a project API key
  // must not be able to mint one.
  routes.get("/smb", requireSession(), (context) =>
    context.json({ data: smbServer(smb?.host ?? null) }),
  );

  routes.get("/smb-credentials", requireSession(), async (context) => {
    const user = context.get("user");
    if (context.req.query("owner") === "all") {
      if (user.role !== "superuser") {
        return context.json(
          failure("FORBIDDEN", "Only a superuser can list everyone's devices"),
          403,
        );
      }
      return context.json({
        data: await listAllSmbCredentials(db, smb?.sessions),
      });
    }
    return context.json({
      data: await listSmbCredentials(db, user.id, smb?.sessions),
    });
  });

  // A service token acts as the owner; it must not mint or cut a credential
  // that outlives it.
  const byMachine = (context: Context<{ Variables: AuthVariables }>) =>
    context.get("sessionId")?.startsWith("oauth:") === true;
  const machineRefusal = failure(
    "FORBIDDEN",
    "Network drive devices are managed from a signed-in browser",
  );

  routes.post("/smb-credentials", requireSession(), async (context) => {
    if (byMachine(context)) return context.json(machineRefusal, 403);
    if (!smb?.host) return context.json(unavailable, 503);
    const parsed = createSmbCredentialInputSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json(
        failure("INVALID_INPUT", "A device name is required"),
        400,
      );
    }
    const expiresAt = parsed.data.expiresAt
      ? new Date(parsed.data.expiresAt)
      : null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) {
      return context.json(
        failure("INVALID_INPUT", "The expiry has already passed"),
        400,
      );
    }
    const user = context.get("user");
    try {
      // Personal is the account's namespace root, which has to exist first.
      await storage.roots({ user });
      const issued = await issueSmbCredential(db, smb.provisioner, {
        deviceName: parsed.data.deviceName,
        expiresAt,
        platform: parsed.data.platform ?? null,
        userId: user.id,
      });
      return context.json({ data: issued }, 201);
    } catch (error) {
      if (error instanceof SmbCredentialError) {
        return context.json(
          failure(error.code, error.message),
          error.code === "DEVICE_LIMIT_REACHED" ? 409 : 400,
        );
      }
      // The host agent's message can name host paths, so it is only logged.
      console.error("SMB provisioning failed", error);
      return context.json(
        failure("SMB_PROVISION_FAILED", "Could not create the connection"),
        502,
      );
    }
  });

  routes.delete("/smb-credentials/:id", requireSession(), async (context) => {
    if (byMachine(context)) return context.json(machineRefusal, 403);
    const user = context.get("user");
    const anyOwner = context.req.query("owner") === "all";
    if (anyOwner && user.role !== "superuser") {
      return context.json(
        failure("FORBIDDEN", "Only a superuser can revoke someone's device"),
        403,
      );
    }
    if (!smb) return context.json(unavailable, 503);
    const id = context.req.param("id");
    const notFound = failure("NOT_FOUND", "Credential not found");
    if (!z.uuid().safeParse(id).success) return context.json(notFound, 404);
    try {
      const revoked = anyOwner
        ? await revokeAnySmbCredential(db, smb.provisioner, id, (device) =>
            options.audit?.(context, { ...device, id }),
          )
        : await revokeSmbCredential(db, smb.provisioner, user.id, id);
      return revoked
        ? context.json({ data: { id } })
        : context.json(notFound, 404);
    } catch (error) {
      // Already marked revoked; the sweep finishes the job on the host.
      console.error("SMB revocation failed", error);
      return context.json(
        failure(
          "SMB_REVOKE_PENDING",
          "The connection is revoked and will be closed shortly",
        ),
        502,
      );
    }
  });

  return routes;
}
