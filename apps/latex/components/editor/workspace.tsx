"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { AssistantSetup } from "@/components/ai/setup";
import { Assistant } from "@/components/assistant/assistant";
import { RenameProject } from "@/components/dashboard/rename-project";
import { SaveTemplate } from "@/components/dashboard/save-template";
import { whoStyle } from "@/components/faces";
import { BackIcon, MoreIcon } from "@/components/icons";
import { Menu } from "@/components/menu";
import { Toaster, toast } from "@/components/toast";
import {
  type Job,
  pauseCompletions,
  useChoice,
  useCompletionsPaused,
} from "@/lib/ai/choice";
import { continueText } from "@/lib/ai/transport";
import { call, messageOf } from "@/lib/api";
import { useBuild } from "@/lib/compile/use-build";
import { colourFor, initials } from "@/lib/people";
import { placeProposal } from "@/lib/project/anchor";
import { accept, reject } from "@/lib/project/decide";
import type { AssetFile, ProjectFile } from "@/lib/project/doc";
import { baseName, extension } from "@/lib/project/paths";
import { canWrite, type Role } from "@/lib/project/roles";
import {
  type ListedProposal,
  onePerPerson,
  type Peer,
  PeersView,
  ProjectView,
  usePeers,
  useProjectView,
} from "@/lib/project/view";
import { useRemembered } from "@/lib/remembered";
import { SyncClient, type SyncSnapshot } from "@/lib/sync/client";
import {
  type PagePlace,
  pageOf,
  parseSyncTex,
  type SourceMap,
  sourceAt,
} from "@/lib/synctex";
import type { TemplateId } from "@/lib/templates";
import { Cite } from "./cite";
import { FileTree } from "./file-tree";
import type { GhostSource } from "./ghost";
import { History } from "./history";
import { type PdfHandle, PdfView } from "./pdf-view";
import { Problems } from "./problems";
import { Share } from "./share";
import { type KeptFiles, Source, type SourceHandle } from "./source";
import { Splitter } from "./splitter";

interface Project {
  id: string;
  name: string;
  template: TemplateId;
  isTemplate: boolean;
}
interface Viewer {
  id: string;
  name: string;
}
interface Session {
  client: SyncClient;
  view: ProjectView;
  peers: PeersView;
}

export function Workspace({
  project,
  viewer,
  role,
}: {
  project: Project;
  viewer: Viewer;
  role: Role;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const { id } = project;
  const { id: person, name } = viewer;
  const startingRole = useRef(role);
  useEffect(() => {
    const client = new SyncClient(
      id,
      {
        id: person,
        name,
        color: colourFor(person),
        colorLight: `${colourFor(person)}33`,
      },
      startingRole.current,
    );
    setSession({
      client,
      view: new ProjectView(client.doc),
      peers: new PeersView(client.awareness),
    });
    return () => {
      setSession(null);
      client.destroy();
    };
  }, [id, person, name]);
  return session ? (
    <Gate session={session} project={project} viewer={viewer} />
  ) : (
    <div className="workspace opening" />
  );
}

function Gate(props: { session: Session; project: Project; viewer: Viewer }) {
  const { client } = props.session;
  const sync = useSyncExternalStore(client.subscribe, client.getSnapshot);
  if (sync.refusal)
    return (
      <main className="missing">
        <h1>{sync.refusal.message}</h1>
        <Link className="button" href="/dashboard">
          Your projects
        </Link>
      </main>
    );
  if (!sync.ready)
    return (
      <div className="workspace opening">
        <p role="status">
          {sync.state === "offline"
            ? "You are offline, and this project has not been opened on this device before."
            : "Opening…"}
        </p>
      </div>
    );
  return <Desk {...props} sync={sync} />;
}

const STATES: Record<SyncSnapshot["state"], string> = {
  connecting: "Connecting…",
  saved: "Saved",
  saving: "Saving…",
  offline: "Offline. Changes are kept on this device.",
  refused: "",
};

const SIDES = ["Files", "Assistant", "Cite"] as const;
type Side = (typeof SIDES)[number];
type Pane = "side" | "source" | "page";

const PICTURES = ["png", "jpg", "jpeg", "gif", "webp"];

function useSourceMap(project: string, build: string | undefined) {
  const [held, setHeld] = useState<{ build: string; map: SourceMap } | null>(
    null,
  );
  useEffect(() => {
    if (!build) return;
    const controller = new AbortController();
    call(`/api/projects/${project}/synctex?build=${build}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const packed = await response.arrayBuffer();
        const [first, second] = new Uint8Array(packed);
        const text =
          first === 0x1f && second === 0x8b
            ? await new Response(
                new Blob([packed])
                  .stream()
                  .pipeThrough(new DecompressionStream("gzip")),
              ).text()
            : new TextDecoder().decode(packed);
        setHeld({ build, map: parseSyncTex(text) });
      })
      // Without the map only the jump between source and page is missing.
      .catch(() => undefined);
    return () => controller.abort();
  }, [project, build]);
  return held && held.build === build ? held.map : null;
}

function Desk({
  session,
  project,
  viewer,
  sync,
}: {
  session: Session;
  project: Project;
  viewer: Viewer;
  sync: SyncSnapshot;
}) {
  const { client } = session;
  const { doc } = client;
  const router = useRouter();
  const snapshot = useProjectView(session.view);
  const peers = usePeers(session.peers);
  const assistant = useChoice("assistant");
  const completions = useChoice("completions");
  const paused = useCompletionsPaused();
  const writes = canWrite(sync.role);
  const { build, typeset } = useBuild(client, project.id);
  const map = useSourceMap(project.id, build.good?.id);

  const [name, setName] = useState(project.name);
  const [openId, setOpenId] = useState<string | null>(null);
  const [landing, setLanding] = useState<number | null>(null);
  const [side, setSide] = useState<Side>("Files");
  const [pane, setPane] = useState<Pane>("source");
  const [history, setHistory] = useState(false);
  const [dialog, setDialog] = useState<
    "share" | Job | "rename" | "template" | null
  >(null);
  const [following, setFollowing] = useState<number | null>(null);
  const [auto, setAuto] = useRemembered("latex:auto", 0);
  const [sideWidth, setSideWidth] = useRemembered("latex:side", 270);
  const [pageWidth, setPageWidth] = useRemembered(
    "latex:page",
    Math.round(innerWidth * 0.42),
  );
  const [wide, setWide] = useState(innerWidth);
  const source = useRef<SourceHandle>(null);
  const page = useRef<PdfHandle>(null);
  const [kept] = useState<KeptFiles>(() => new Map());

  const file: ProjectFile | null =
    snapshot.files.find((entry) => entry.id === openId) ??
    snapshot.files.find((entry) => entry.id === snapshot.main) ??
    snapshot.files[0] ??
    null;

  useEffect(() => {
    const measure = () => setWide(innerWidth);
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, []);
  useEffect(() => {
    document.title = `${name} · LaTeX`;
  }, [name]);
  useEffect(
    () =>
      client.onNotice((notice) => {
        if (notice.type === "renamed") setName(notice.name);
      }),
    [client],
  );

  // A new project opens with its page already set.
  const begun = useRef(false);
  useEffect(() => {
    if (begun.current || !build.loaded) return;
    begun.current = true;
    if (!build.latest && sync.state !== "offline") void typeset();
  }, [build.loaded, build.latest, sync.state, typeset]);

  const show = useCallback((id: string, line: number | null) => {
    setPane("source");
    setLanding(line);
    setOpenId(id);
    if (line !== null) source.current?.reveal(line);
  }, []);
  const open = (id: string) => {
    setFollowing(null);
    if (id !== file?.id) show(id, null);
    setPane("source");
  };
  const goTo = (path: string, line: number) => {
    const target = snapshot.files.find((entry) => entry.path === path);
    if (!target) return toast(`${path} is not one of the project’s files`);
    if (target.id === file?.id) {
      setPane("source");
      source.current?.reveal(line);
    } else show(target.id, line);
  };

  const showOnPage = () => {
    if (!file || !map) return toast("Typeset it first");
    const place: PagePlace | null = pageOf(
      map,
      file.path,
      source.current?.line() ?? 1,
    );
    if (!place) return toast("That line is not on a page");
    setPane("page");
    page.current?.show(place);
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    if (event.key === "s" || event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void typeset();
    } else if (event.key === "j" && !event.shiftKey) {
      event.preventDefault();
      showOnPage();
    }
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    addEventListener("keydown", listen, true);
    return () => removeEventListener("keydown", listen, true);
  }, []);

  // After a failure, completions wait before asking by themselves again.
  const resting = useRef(0);
  useEffect(() => {
    if (completions) resting.current = 0;
  }, [completions]);

  // A file dropped beside the list would otherwise replace the page.
  useEffect(() => {
    const hold = (event: DragEvent) => {
      if (
        event.defaultPrevented ||
        !event.dataTransfer?.types.includes("Files")
      )
        return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    };
    addEventListener("dragover", hold);
    addEventListener("drop", hold);
    return () => {
      removeEventListener("dragover", hold);
      removeEventListener("drop", hold);
    };
  }, []);

  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(later.current), []);
  const onTyped = () => {
    setFollowing(null);
    clearTimeout(later.current);
    if (auto) later.current = setTimeout(() => void typeset(), 2_000);
  };

  // Following somebody keeps their line in view until you type.
  const leader = peers.find((peer) => peer.client === following) ?? null;
  const leaderFile = leader?.file ?? null;
  const leaderLine = leader?.line ?? null;
  const follow = useEffectEvent((id: string, line: number | null) => {
    if (id === file?.id) {
      if (line) source.current?.reveal(line, false);
    } else {
      setLanding(line);
      setOpenId(id);
    }
  });
  useEffect(() => {
    if (leaderFile) follow(leaderFile, leaderLine);
  }, [leaderFile, leaderLine]);

  const problems = useMemo(
    () => (build.latest?.ok === false ? build.latest.diagnostics : []),
    [build.latest],
  );
  const filePath = file?.path;
  const fileProblems = useMemo(
    () => problems.filter((entry) => entry.file === filePath),
    [problems, filePath],
  );
  const troubled = useMemo(
    () => new Set(problems.flatMap((entry) => entry.file ?? [])),
    [problems],
  );

  const onAccept = async (id: string) => {
    const refusal = await accept(doc, project.id, id, viewer.id);
    if (refusal) toast(refusal);
  };
  const onReject = (id: string) => reject(doc, id, viewer.id);
  const showProposal = (proposal: ListedProposal) => {
    const place = placeProposal(doc, proposal);
    if (place.kind === "gone") return toast("The file it belongs to is gone");
    const line = place.text.toString().slice(0, place.span.from).split("\n");
    if (proposal.file === file?.id) {
      setPane("source");
      source.current?.reveal(line.length);
    } else show(proposal.file, line.length);
  };

  const onContinue: GhostSource["ask"] = async (
    before,
    after,
    signal,
    asked,
  ) => {
    const choice = completions ?? (asked ? assistant : null);
    if (!choice) {
      if (asked) setDialog("completions");
      return null;
    }
    if (!asked && Date.now() < resting.current) return null;
    try {
      return await continueText(choice, before, after, signal);
    } catch (error) {
      if (signal.aborted) return null;
      // Said once, then left alone: it would fail again at the next pause.
      if (asked || Date.now() > resting.current) toast(messageOf(error));
      resting.current = Date.now() + 60_000;
      return null;
    }
  };

  const phase = build.phase;
  const busy = phase.kind !== "idle";
  const label =
    phase.kind === "queued"
      ? `${phase.ahead} ahead of you`
      : phase.kind === "running"
        ? "Typesetting…"
        : phase.kind === "theirs"
          ? `${phase.by} is typesetting`
          : "Typeset";
  const pdf = build.good
    ? `/api/projects/${project.id}/pdf?build=${build.good.id}`
    : null;
  const width = side === "Files" ? sideWidth : Math.max(sideWidth, 350);
  const columns: CSSProperties & Record<`--${string}`, string> = {
    "--side": `${width}px`,
    "--page": `${Math.min(pageWidth, wide - width - 320)}px`,
  };

  return (
    <div className="workspace" data-pane={pane}>
      <header className="bar">
        <Link
          href="/dashboard"
          className="icon-button"
          aria-label="Your projects"
        >
          <BackIcon />
        </Link>
        {sync.role === "owner" ? (
          <button
            type="button"
            className="bar-name"
            title="Rename"
            onClick={() => setDialog("rename")}
          >
            {name}
          </button>
        ) : (
          <span className="bar-name">{name}</span>
        )}
        {project.isTemplate && <span className="bar-tag">Template</span>}
        {!writes && <span className="bar-tag">Reading only</span>}
        <span className="bar-state" data-state={sync.state} role="status">
          {STATES[sync.state]}
        </span>
        <Presence
          peers={onePerPerson(peers)}
          following={following}
          onFollow={(client) =>
            setFollowing(client === following ? null : client)
          }
        />
        <button
          type="button"
          className="quiet-button"
          onClick={() => setDialog("share")}
        >
          Share
        </button>
        <button
          type="button"
          className="quiet-button bar-history"
          aria-pressed={history}
          onClick={() => setHistory(!history)}
        >
          History
        </button>
        <Menu
          label="More"
          trigger={<MoreIcon />}
          items={[
            pdf !== null && { label: "Download PDF", href: `${pdf}&download` },
            {
              label: "Download source",
              href: `/api/projects/${project.id}/archive`,
            },
            { label: "Show line on the page  ⌘J", run: showOnPage },
            {
              label: auto ? "Stop typesetting as I type" : "Typeset as I type",
              run: () => setAuto(auto ? 0 : 1),
            },
            { label: "History", run: () => setHistory(true) },
            !project.isTemplate && {
              label: "Save as a template",
              run: () => setDialog("template"),
            },
            { label: "Assistant settings", run: () => setDialog("assistant") },
            completions && {
              label: paused ? "Turn on completions" : "Turn off completions",
              run: () => pauseCompletions(!paused),
            },
            {
              label: "Completion settings",
              run: () => setDialog("completions"),
            },
          ]}
        />
        <button
          type="button"
          className="button typeset"
          title="⌘S or ⌘Enter"
          aria-busy={busy}
          disabled={phase.kind === "running" || phase.kind === "queued"}
          onClick={() => typeset()}
        >
          {label}
        </button>
      </header>

      {leader && (
        <p className="following" style={whoStyle(leader.id)}>
          Following {leader.name}
          <button
            type="button"
            className="quiet-button"
            onClick={() => setFollowing(null)}
          >
            Stop
          </button>
        </p>
      )}

      {history ? (
        <History
          doc={doc}
          client={client}
          project={project.id}
          canWrite={writes}
          onClose={() => setHistory(false)}
        />
      ) : (
        <div className="desk-grid" style={columns}>
          <section className="side" aria-label="Project">
            <div className="tabs" role="tablist">
              {SIDES.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  role="tab"
                  aria-selected={side === entry}
                  onClick={() => setSide(entry)}
                >
                  {entry}
                </button>
              ))}
            </div>
            <div
              className="side-body"
              role="tabpanel"
              hidden={side !== "Files"}
            >
              <FileTree
                doc={doc}
                project={project.id}
                snapshot={snapshot}
                open={file?.id ?? null}
                peers={peers}
                troubled={troubled}
                canWrite={writes}
                onOpen={open}
              />
            </div>
            <div
              className="side-body"
              role="tabpanel"
              hidden={side !== "Assistant"}
            >
              <Assistant
                project={project.id}
                host={{
                  doc,
                  person: viewer.id,
                  canWrite: writes,
                  build: build.latest,
                }}
                context={() =>
                  source.current?.context() ?? {
                    file: file?.path ?? null,
                    line: null,
                    selection: null,
                  }
                }
                snapshot={snapshot}
                shown={side === "Assistant"}
                onSetup={() => setDialog("assistant")}
                onShow={showProposal}
                onAccept={onAccept}
                onReject={onReject}
              />
            </div>
            <div className="side-body" role="tabpanel" hidden={side !== "Cite"}>
              <Cite
                doc={doc}
                canWrite={writes}
                onCite={(key) =>
                  source.current?.insert(`\\cite{${key}}`) ?? false
                }
              />
            </div>
          </section>
          <Splitter
            label="Width of the side panel"
            value={width}
            min={210}
            max={480}
            onChange={setSideWidth}
          />
          <section className="middle" aria-label="Source">
            {file && <h2 className="file-name">{file.path}</h2>}
            {!file ? (
              <p className="note empty">This project has no files.</p>
            ) : file.kind === "text" ? (
              <Source
                key={file.id}
                ref={source}
                file={file}
                isMain={file.id === snapshot.main}
                isMulti={
                  snapshot.files.filter(
                    (entry) => extension(entry.path) === "tex",
                  ).length > 1
                }
                awareness={client.awareness}
                readOnly={!writes}
                problems={fileProblems}
                actions={{ accept: onAccept, reject: onReject }}
                kept={kept}
                landing={landing}
                onTyped={onTyped}
                completes={completions !== null && !paused}
                onContinue={onContinue}
              />
            ) : (
              <Figure project={project.id} file={file} />
            )}
          </section>
          <Splitter
            label="Width of the pages"
            value={pageWidth}
            min={280}
            max={Math.max(300, wide - width - 320)}
            direction={-1}
            onChange={setPageWidth}
          />
          <section className="pages" aria-label="Pages">
            <Problems build={build} onGo={goTo} />
            {pdf ? (
              <PdfView
                ref={page}
                url={pdf}
                onPick={(at, x, y) => {
                  const found = map && sourceAt(map, at, x, y);
                  if (found) goTo(found.file, found.line);
                }}
              />
            ) : (
              <p className="note empty" role="status">
                {busy ? label : build.loaded ? "Not typeset yet" : ""}
              </p>
            )}
          </section>
        </div>
      )}

      {!history && (
        <nav className="panes" aria-label="Show">
          {(
            [
              ["side", side],
              ["source", "Source"],
              ["page", "Page"],
            ] as const
          ).map(([entry, title]) => (
            <button
              key={entry}
              type="button"
              aria-pressed={pane === entry}
              onClick={() => setPane(entry)}
            >
              {title}
            </button>
          ))}
        </nav>
      )}

      <Share
        open={dialog === "share"}
        onClose={() => setDialog(null)}
        project={project.id}
        me={viewer.id}
        role={sync.role}
        client={client}
      />
      <AssistantSetup
        open={dialog === "assistant" || dialog === "completions"}
        job={dialog === "completions" ? "completions" : "assistant"}
        onClose={() => {
          if (dialog === "assistant") setSide("Assistant");
          setDialog(null);
        }}
      />
      <RenameProject
        project={dialog === "rename" ? { id: project.id, name } : null}
        onClose={() => setDialog(null)}
        onDone={(next) => {
          setName(next);
          router.refresh();
        }}
      />
      <SaveTemplate
        project={dialog === "template" ? { id: project.id, name } : null}
        onClose={() => setDialog(null)}
      />
      <Toaster />
    </div>
  );
}

function Presence({
  peers,
  following,
  onFollow,
}: {
  peers: Peer[];
  following: number | null;
  onFollow: (client: number) => void;
}) {
  return (
    <span className="faces">
      {peers.slice(0, 6).map((peer) => (
        <button
          key={peer.client}
          type="button"
          className="face"
          style={whoStyle(peer.id)}
          title={`Follow ${peer.name}`}
          aria-label={`Follow ${peer.name}`}
          aria-pressed={peer.client === following}
          onClick={() => onFollow(peer.client)}
        >
          {initials(peer.name)}
        </button>
      ))}
      {peers.length > 6 && (
        <span className="face more">+{peers.length - 6}</span>
      )}
    </span>
  );
}

function Figure({ project, file }: { project: string; file: AssetFile }) {
  const name = baseName(file.path);
  const url = `/api/projects/${project}/assets/${file.asset.sha}?name=${encodeURIComponent(name)}`;
  const kind = extension(file.path);
  if (kind === "pdf")
    return <PdfView ref={null} url={url} onPick={() => undefined} />;
  return (
    <div className="figure">
      {PICTURES.includes(kind) ? (
        <img src={url} alt={name} />
      ) : (
        <p className="note">No preview for this kind of file</p>
      )}
      <p className="note">{(file.asset.size / 1024).toFixed(0)} KB</p>
    </div>
  );
}
