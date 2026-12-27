"use client";

import { useCallback, useEffect, useState } from "react";

import { Dialog } from "@/components/dialog";
import { whoStyle } from "@/components/faces";
import { CheckIcon, CopyIcon } from "@/components/icons";
import { call, getJson, messageOf } from "@/lib/api";
import { initials } from "@/lib/people";
import type { Role } from "@/lib/project/roles";
import type { Collaborator } from "@/lib/projects";
import type { SyncClient } from "@/lib/sync/client";

type InviteRole = Exclude<Role, "owner">;
interface Access {
  members: Collaborator[];
  invites: { role: InviteRole; token: string }[];
}

const LINKS: { role: InviteRole; title: string }[] = [
  { role: "editor", title: "Anyone with this link can edit" },
  { role: "viewer", title: "Anyone with this link can read" },
];

export function Share({
  open,
  onClose,
  project,
  me,
  role,
  client,
}: {
  open: boolean;
  onClose: () => void;
  project: string;
  me: string;
  role: Role;
  client: SyncClient;
}) {
  return (
    <Dialog open={open} onClose={onClose} title="Share">
      <Panel project={project} me={me} role={role} client={client} />
    </Dialog>
  );
}

function Panel({
  project,
  me,
  role,
  client,
}: {
  project: string;
  me: string;
  role: Role;
  client: SyncClient;
}) {
  const [access, setAccess] = useState<Access | null>(null);
  const [problem, setProblem] = useState("");
  const [copied, setCopied] = useState<InviteRole | null>(null);
  const own = role === "owner";
  const path = `/api/projects/${project}`;

  const load = useCallback(async () => {
    try {
      setAccess(await getJson<Access>(`${path}/members`));
    } catch (error) {
      setProblem(messageOf(error));
    }
  }, [path]);
  useEffect(() => {
    void load();
    return client.onNotice((notice) => {
      if (notice.type === "members") void load();
    });
  }, [load, client]);

  const act = async (what: () => Promise<unknown>) => {
    setProblem("");
    try {
      await what();
      await load();
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  const linkFor = (token: string) =>
    `${location.origin}/doc/${project}?invite=${token}`;
  const copy = async (which: InviteRole, token: string) => {
    await navigator.clipboard.writeText(linkFor(token));
    setCopied(which);
    setTimeout(() => setCopied(null), 2_000);
  };

  if (!access)
    return (
      <p className={problem ? "problem" : "note"}>{problem || "Loading…"}</p>
    );
  return (
    <div className="share">
      {own &&
        LINKS.map(({ role: kind, title }) => {
          const token = access.invites.find(
            (invite) => invite.role === kind,
          )?.token;
          return (
            <section key={kind}>
              <h3>{title}</h3>
              {token ? (
                <div className="share-link">
                  <input
                    className="field"
                    readOnly
                    aria-label={title}
                    value={linkFor(token)}
                    onFocus={(event) => event.target.select()}
                  />
                  <button
                    type="button"
                    className="button"
                    onClick={() => copy(kind, token)}
                  >
                    {copied === kind ? <CheckIcon /> : <CopyIcon />}
                    {copied === kind ? "Copied" : "Copy"}
                  </button>
                  <button
                    type="button"
                    className="quiet-button"
                    onClick={() =>
                      act(() =>
                        call(`${path}/invites?role=${kind}`, {
                          method: "DELETE",
                        }),
                      )
                    }
                  >
                    Turn off
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="quiet-button"
                  onClick={() =>
                    act(() =>
                      call(`${path}/invites`, {
                        method: "POST",
                        json: { role: kind },
                      }),
                    )
                  }
                >
                  Create a link
                </button>
              )}
            </section>
          );
        })}
      <section>
        <h3>People</h3>
        <ul>
          {access.members.map((person) => (
            <li key={person.id}>
              <span className="face" style={whoStyle(person.id)}>
                {initials(person.name)}
              </span>
              <span className="grow">
                {person.name}
                {person.id === me && " (you)"}
              </span>
              {own && person.role !== "owner" ? (
                <>
                  <select
                    className="field"
                    aria-label={`What ${person.name} can do`}
                    value={person.role}
                    onChange={(event) =>
                      act(() =>
                        call(`${path}/members`, {
                          method: "PATCH",
                          json: { person: person.id, role: event.target.value },
                        }),
                      )
                    }
                  >
                    <option value="editor">Can edit</option>
                    <option value="viewer">Can read</option>
                  </select>
                  <button
                    type="button"
                    className="quiet-button"
                    onClick={() =>
                      act(() =>
                        call(
                          `${path}/members?person=${encodeURIComponent(person.id)}`,
                          { method: "DELETE" },
                        ),
                      )
                    }
                  >
                    Remove
                  </button>
                </>
              ) : (
                <span className="note">
                  {person.role === "owner"
                    ? "Owner"
                    : person.role === "editor"
                      ? "Can edit"
                      : "Can read"}
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
