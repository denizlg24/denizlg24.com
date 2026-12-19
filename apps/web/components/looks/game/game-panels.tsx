import {
  ArrowUpRight,
  Check,
  Copy,
  FileDown,
  Gift,
  Lock,
  Mail,
  RotateCcw,
  Trophy,
  X,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { type ReactNode, useEffect, useState } from "react";
import { FaGithub, FaInstagram, FaLinkedin } from "react-icons/fa6";
import { ContactForm } from "@/app/contact/components/contact-form";
import { cn, iconMap } from "@/lib/utils";
import { ACHIEVEMENT_IDS, ACHIEVEMENTS, type Progress } from "./progress";
import { recordGameEvent, resetProgress } from "./progress-store";
import type { GameData, GameLink, PanelKind } from "./types";

export const pixelFrame =
  "border-2 border-[#f1e6c2] bg-[#0f1a14]/95 shadow-[0_0_0_2px_#0b1210,6px_6px_0_0_rgba(0,0,0,0.45)]";

const SOCIALS = [
  {
    href: "https://www.linkedin.com/in/deniz-g%C3%BCnes-068509263/",
    label: "LinkedIn",
    icon: FaLinkedin,
  },
  { href: "https://github.com/denizlg24", label: "GitHub", icon: FaGithub },
  {
    href: "https://www.instagram.com/denizlg24",
    label: "Instagram",
    icon: FaInstagram,
  },
  {
    href: "mailto:denizlgunes@oceaninformatix.com",
    label: "Email",
    icon: Mail,
  },
];

function Frame({
  title,
  kicker,
  onClose,
  children,
  wide,
}: {
  title: string;
  kicker?: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className={cn(
        "pointer-events-auto relative flex max-h-[min(80svh,46rem)] w-full flex-col text-[#ddd5b8]",
        wide ? "max-w-4xl" : "max-w-2xl",
        pixelFrame,
      )}
    >
      <header className="flex items-start justify-between gap-4 border-b-2 border-[#f1e6c2]/25 px-5 py-4">
        <div className="min-w-0">
          {kicker ? (
            <p className="font-pixel text-xs uppercase tracking-[0.14em] text-[#f0b860]">
              {kicker}
            </p>
          ) : null}
          <h2 className="font-pixel text-2xl text-[#f1e6c2] sm:text-3xl">
            {title}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="inline-flex shrink-0 items-center gap-1.5 border-2 border-[#f1e6c2]/60 px-2 py-1 font-pixel text-xs text-[#f1e6c2] hover:bg-[#f1e6c2] hover:text-[#0f1a14]"
        >
          ESC <X className="size-3.5" aria-hidden />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">{children}</div>
    </div>
  );
}

function PixelButton({
  href,
  children,
  onClick,
  external,
  className,
}: {
  href: string;
  children: ReactNode;
  onClick?: () => void;
  external?: boolean;
  className?: string;
}) {
  const cls = cn(
    "inline-flex items-center gap-2 border-2 border-[#0b1210] bg-[#f0b860] px-3 py-1.5 font-pixel text-sm text-[#131c16] shadow-[3px_3px_0_0_#0b1210] transition-transform hover:-translate-y-0.5 active:translate-y-0 active:shadow-none",
    className,
  );
  if (external || href.startsWith("http") || href.startsWith("mailto:")) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onClick}
        className={cls}
      >
        {children}
      </a>
    );
  }
  return (
    <Link href={href} onClick={onClick} className={cls}>
      {children}
    </Link>
  );
}

function Links({ links }: { links: GameLink[] }) {
  if (links.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
      {links.map((link) => {
        const Icon = iconMap[link.icon];
        return (
          <a
            key={link.url}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-[#f1e6c2] underline decoration-[#f1e6c2]/30 underline-offset-4 hover:decoration-[#f0b860]"
          >
            <Icon className="size-3.5" aria-hidden />
            {link.label}
          </a>
        );
      })}
    </div>
  );
}

function Tags({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {tags.slice(0, 8).map((tag) => (
        <li
          key={tag}
          className="border border-[#f1e6c2]/30 px-1.5 py-0.5 font-pixel text-[11px] text-[#b0b896]"
        >
          {tag}
        </li>
      ))}
    </ul>
  );
}

function AboutPanel({
  data,
  onClose,
}: {
  data: GameData;
  onClose: () => void;
}) {
  return (
    <Frame kicker="The cabin" title="Deniz Lopes Güneş" onClose={onClose} wide>
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_13rem]">
        <div className="flex flex-col gap-4 text-[15px] leading-relaxed">
          <p>
            I&apos;m Deniz, an engineer from Portugal now based in Copenhagen. I
            work as an{" "}
            <strong className="text-[#f1e6c2]">AI Engineer at Pandora</strong>,
            architecting agentic systems that automate and optimise workflows at
            enterprise scale.
          </p>
          <p>
            Alongside it I&apos;m doing my{" "}
            <strong className="text-[#f1e6c2]">
              MSc in Computer Science and Engineering at DTU
            </strong>
            , specialising in chip design and hardware/software co-design. It
            follows my BSc at FEUP and a research internship at INESC TEC, where
            I built a GNN-guided partitioning method for mapping dataflow graphs
            onto CGRAs and published it as first author at INForum 2026.
          </p>
          <p>
            Before that I spent two years as co-founder and sole engineer of
            Ocean Informatix, and I still run my own self-hosted platform: a
            deployment control plane, authentication, storage and an MCP layer
            for AI agents, on a Raspberry Pi and my own servers.
          </p>
          <p>
            Before software there was sport: handball for Portugal&apos;s U19
            team, then American football in Germany with the Schwäbisch Hall
            Unicorns.
          </p>
        </div>
        <div className="flex flex-col gap-4">
          <div className="overflow-hidden border-2 border-[#f1e6c2]/60 bg-[#2a3a2c]">
            <Image
              src="/headshot-square.png"
              alt="Deniz"
              width={256}
              height={256}
              className="aspect-square h-auto w-full object-cover"
            />
          </div>
          <PixelButton
            href={data.cvUrl}
            external
            onClick={() =>
              recordGameEvent({ kind: "flag", flag: "resume-read" })
            }
          >
            <FileDown className="size-4" aria-hidden /> Unroll the résumé
          </PixelButton>
          <div className="flex items-center gap-4">
            {SOCIALS.map((social) => (
              <a
                key={social.label}
                href={social.href}
                aria-label={social.label}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#f0b860] hover:text-[#f1e6c2]"
              >
                <social.icon className="size-5" />
              </a>
            ))}
          </div>
        </div>
      </div>
    </Frame>
  );
}

function ProjectPanel({
  data,
  projectId,
  fresh,
  onClose,
}: {
  data: GameData;
  projectId: string;
  fresh: boolean;
  onClose: () => void;
}) {
  const project = data.projects.find((entry) => entry.id === projectId);
  if (!project) return null;
  return (
    <Frame
      kicker={fresh ? "You unwrapped a project!" : "Project"}
      title={project.title}
      onClose={onClose}
      wide
    >
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <div className="flex flex-col gap-4">
          <p className="text-[15px] leading-relaxed">{project.subtitle}</p>
          <Tags tags={project.tags} />
          <Links links={project.links} />
          <div>
            <PixelButton href={`/projects/${project.id}`}>
              Read the full write-up{" "}
              <ArrowUpRight className="size-4" aria-hidden />
            </PixelButton>
          </div>
        </div>
        {project.image ? (
          <Image
            src={project.image}
            alt=""
            width={640}
            height={360}
            className="aspect-video h-auto w-full border-2 border-[#f1e6c2]/40 object-cover"
          />
        ) : null}
      </div>
    </Frame>
  );
}

function WorkshopPanel({
  data,
  progress,
  onClose,
}: {
  data: GameData;
  progress: Progress;
  onClose: () => void;
}) {
  const found = data.projects.filter((p) =>
    progress.presents.includes(p.id),
  ).length;
  return (
    <Frame
      kicker={`Workshop · ${found}/${data.projects.length} unwrapped`}
      title="The workbench"
      onClose={onClose}
      wide
    >
      <ol className="grid gap-3 sm:grid-cols-2">
        {data.projects.map((project) => {
          const unwrapped = progress.presents.includes(project.id);
          return (
            <li key={project.id}>
              <Link
                href={`/projects/${project.id}`}
                className="group flex h-full gap-3 border-2 border-[#f1e6c2]/20 p-3 transition-colors hover:border-[#f0b860]"
              >
                <span
                  className={cn(
                    "mt-0.5 grid size-8 shrink-0 place-items-center border-2",
                    unwrapped
                      ? "border-[#f0b860] text-[#f0b860]"
                      : "border-[#f1e6c2]/30 text-[#f1e6c2]/40",
                  )}
                  title={unwrapped ? "Unwrapped" : "Still wrapped"}
                >
                  {unwrapped ? (
                    <Check className="size-4" />
                  ) : (
                    <Gift className="size-4" />
                  )}
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-1 font-pixel text-base text-[#f1e6c2]">
                    {project.title}
                    {project.featured ? (
                      <span className="text-[#f0b860]">★</span>
                    ) : null}
                  </span>
                  <span className="mt-1 line-clamp-2 block text-sm text-[#b0b896]">
                    {project.subtitle}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </Frame>
  );
}

function LibraryPanel({
  data,
  onClose,
}: {
  data: GameData;
  onClose: () => void;
}) {
  return (
    <Frame
      kicker={`Library · ${data.posts.length} scrolls`}
      title="The library"
      onClose={onClose}
      wide
    >
      <ol className="flex flex-col divide-y-2 divide-[#f1e6c2]/10">
        {data.posts.map((post) => (
          <li key={post.slug}>
            <Link
              href={`/blog/${post.slug}`}
              className="group flex flex-col gap-1 py-3"
            >
              <span className="flex items-baseline justify-between gap-4">
                <span className="font-pixel text-lg text-[#f1e6c2] group-hover:text-[#f0b860]">
                  {post.title}
                </span>
                <span className="shrink-0 font-pixel text-xs tabular-nums text-[#b0b896]">
                  {new Date(post.date).toLocaleDateString("en-GB", {
                    month: "short",
                    year: "numeric",
                  })}{" "}
                  · {post.timeToRead} min
                </span>
              </span>
              <span className="line-clamp-2 text-sm text-[#b0b896]">
                {post.excerpt}
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </Frame>
  );
}

function SignpostPanel({
  data,
  timelineId,
  onClose,
}: {
  data: GameData;
  timelineId: string;
  onClose: () => void;
}) {
  const index = data.timeline.findIndex((entry) => entry.id === timelineId);
  const item = data.timeline[index];
  if (!item) return null;
  const category = {
    work: "Work",
    education: "Education",
    personal: "Personal",
  }[item.category];
  return (
    <Frame
      kicker={`Trail of Years · ${index + 1}/${data.timeline.length} · ${category}`}
      title={item.title}
      onClose={onClose}
    >
      <div className="flex gap-4">
        {item.logoUrl ? (
          // biome-ignore lint/performance/noImgElement: logos are arbitrary remote URLs
          <img
            src={item.logoUrl}
            alt=""
            width={48}
            height={48}
            className="size-12 shrink-0 border-2 border-[#f1e6c2]/30 object-cover"
          />
        ) : null}
        <div className="flex min-w-0 flex-col gap-3">
          <p className="text-[15px]">{item.subtitle}</p>
          <p className="font-pixel text-sm tabular-nums text-[#f0b860]">
            {item.dateFrom} – {item.dateTo ?? "now"}
          </p>
          {item.topics.length > 0 ? (
            <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm leading-relaxed text-[#ddd5b8] marker:text-[#f0b860]">
              {item.topics.map((topic) => (
                <li key={topic}>{topic}</li>
              ))}
            </ul>
          ) : null}
          <Links links={item.links} />
        </div>
      </div>
    </Frame>
  );
}

function PostOfficePanel({ onClose }: { onClose: () => void }) {
  return (
    <Frame kicker="Post office" title="Write Deniz a letter" onClose={onClose}>
      <div className="[&_input]:bg-[#131c16] [&_textarea]:bg-[#131c16]">
        <ContactForm />
      </div>
    </Frame>
  );
}

function ClockTowerPanel({ onClose }: { onClose: () => void }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const time = now.toLocaleTimeString("en-GB", {
    timeZone: "Europe/Copenhagen",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const day = now.toLocaleDateString("en-GB", {
    timeZone: "Europe/Copenhagen",
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  return (
    <Frame kicker="Clock tower" title="Copenhagen time" onClose={onClose}>
      <div className="flex flex-col items-start gap-4">
        <p className="font-pixel text-5xl tabular-nums text-[#f1e6c2]">
          {time}
        </p>
        <p className="font-pixel text-sm text-[#b0b896]">{day}</p>
        <PixelButton href="/now">
          What Deniz is doing now{" "}
          <ArrowUpRight className="size-4" aria-hidden />
        </PixelButton>
      </div>
    </Frame>
  );
}

function NoticeBoardPanel({
  data,
  onClose,
}: {
  data: GameData;
  onClose: () => void;
}) {
  return (
    <Frame kicker="Notice board" title="Find Deniz elsewhere" onClose={onClose}>
      <ul className="grid gap-3 sm:grid-cols-2">
        {SOCIALS.map((social) => (
          <li key={social.label}>
            <a
              href={social.href}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 border-2 border-[#f1e6c2]/20 p-3 font-pixel text-[#f1e6c2] hover:border-[#f0b860]"
            >
              <social.icon className="size-5 text-[#f0b860]" /> {social.label}
            </a>
          </li>
        ))}
      </ul>
      <div className="mt-5 flex flex-wrap gap-3">
        <PixelButton
          href={data.cvUrl}
          external
          onClick={() => recordGameEvent({ kind: "flag", flag: "resume-read" })}
        >
          <FileDown className="size-4" aria-hidden /> Résumé
        </PixelButton>
        <PixelButton href="/projects">All projects</PixelButton>
        <PixelButton href="/blog">All posts</PixelButton>
      </div>
    </Frame>
  );
}

function TerminalPanel({ onClose }: { onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const command = "ssh me.denizlg24.com";
  return (
    <Frame kicker="Terminal" title="A shell in the snow" onClose={onClose}>
      <div className="border-2 border-[#5be38a]/40 bg-[#07100b] p-4 font-mono text-sm text-[#5be38a]">
        <p>
          <span className="text-[#f0b860]">$</span> {command}
        </p>
        <p className="mt-2 text-[#5be38a]/70">
          Deniz's corner of the internet, over SSH. Run it from any shell.
        </p>
        <p className="mt-2">
          <span className="text-[#f0b860]">$</span>
          <span className="ml-1 inline-block h-4 w-2 translate-y-0.5 animate-caret-blink bg-[#5be38a]" />
        </p>
      </div>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard
            ?.writeText(command)
            .then(() => setCopied(true));
        }}
        className="mt-4 inline-flex items-center gap-2 border-2 border-[#0b1210] bg-[#f0b860] px-3 py-1.5 font-pixel text-sm text-[#131c16] shadow-[3px_3px_0_0_#0b1210]"
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}{" "}
        {copied ? "Copied" : "Copy command"}
      </button>
    </Frame>
  );
}

function QuestsPanel({
  progress,
  onClose,
}: {
  progress: Progress;
  onClose: () => void;
}) {
  const earned = progress.achievements.length;
  return (
    <Frame
      kicker={`${earned}/${ACHIEVEMENT_IDS.length} achievements · ${progress.xp} XP`}
      title="Quest log"
      onClose={onClose}
      wide
    >
      <ul className="grid gap-2 sm:grid-cols-2">
        {ACHIEVEMENT_IDS.map((id) => {
          const def = ACHIEVEMENTS[id];
          const done = progress.achievements.includes(id);
          return (
            <li
              key={id}
              className={cn(
                "flex items-start gap-3 border-2 p-3",
                done
                  ? "border-[#f0b860]/70 bg-[#f0b860]/10"
                  : "border-[#f1e6c2]/15",
              )}
            >
              <span
                className={cn(
                  "mt-0.5",
                  done ? "text-[#f0b860]" : "text-[#f1e6c2]/30",
                )}
              >
                {done ? (
                  <Trophy className="size-5" />
                ) : (
                  <Lock className="size-5" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span
                    className={cn(
                      "font-pixel",
                      done ? "text-[#f1e6c2]" : "text-[#b0b896]",
                    )}
                  >
                    {def.title}
                  </span>
                  <span className="font-pixel text-xs tabular-nums text-[#f0b860]">
                    +{def.xp}
                  </span>
                </span>
                <span className="block text-sm text-[#b0b896]">
                  {def.description}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      <div className="mt-5 grid gap-2 font-pixel text-sm text-[#b0b896] sm:grid-cols-3">
        <p>
          Presents · {progress.presents.length}/{progress.totals.presents}
        </p>
        <p>
          Signposts · {progress.signposts.length}/{progress.totals.signposts}
        </p>
        <p>Pages read · {progress.pages.length}</p>
      </div>
      <button
        type="button"
        onClick={() => {
          if (
            window.confirm(
              "Start over? Every achievement and present goes back in the snow.",
            )
          )
            resetProgress();
        }}
        className="mt-5 inline-flex items-center gap-1.5 font-pixel text-xs text-[#b0b896] underline underline-offset-4 hover:text-[#f1e6c2]"
      >
        <RotateCcw className="size-3.5" aria-hidden /> Reset progress
      </button>
    </Frame>
  );
}

const CONTROLS: Array<[string, string]> = [
  ["WASD / arrows", "Walk"],
  ["E / Enter", "Interact"],
  ["Space", "Throw a snowball"],
  ["Q", "Quest log"],
  ["M", "Sound on/off"],
  ["Esc", "Close"],
];

function HelpPanel({ onClose }: { onClose: () => void }) {
  return (
    <Frame kicker="Lopes Hollow" title="Controls" onClose={onClose}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
        {CONTROLS.map(([key, action]) => (
          <div key={key} className="contents">
            <dt className="font-pixel text-[#f0b860]">{key}</dt>
            <dd>{action}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-sm text-[#b0b896]">
        On a touch screen: drag the left pad to walk, A to interact, B to throw.
      </p>
    </Frame>
  );
}

export function GamePanel({
  panel,
  data,
  progress,
  onClose,
}: {
  panel: PanelKind;
  data: GameData;
  progress: Progress;
  onClose: () => void;
}) {
  switch (panel.kind) {
    case "about":
      return <AboutPanel data={data} onClose={onClose} />;
    case "project":
      return (
        <ProjectPanel
          data={data}
          projectId={panel.projectId}
          fresh={panel.fresh}
          onClose={onClose}
        />
      );
    case "workshop":
      return (
        <WorkshopPanel data={data} progress={progress} onClose={onClose} />
      );
    case "library":
      return <LibraryPanel data={data} onClose={onClose} />;
    case "signpost":
      return (
        <SignpostPanel
          data={data}
          timelineId={panel.timelineId}
          onClose={onClose}
        />
      );
    case "post-office":
      return <PostOfficePanel onClose={onClose} />;
    case "clock-tower":
      return <ClockTowerPanel onClose={onClose} />;
    case "notice-board":
      return <NoticeBoardPanel data={data} onClose={onClose} />;
    case "terminal":
      return <TerminalPanel onClose={onClose} />;
    case "quests":
      return <QuestsPanel progress={progress} onClose={onClose} />;
    case "help":
      return <HelpPanel onClose={onClose} />;
  }
}
