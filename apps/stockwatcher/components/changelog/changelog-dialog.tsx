"use client";

import { ArrowRight, Pause, Play } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { useIbkr } from "@/components/options/trades-access";
import { useMediaQuery } from "@/components/shell/hooks";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { type ChangelogMedia, type Release, releases } from "@/lib/changelog";
import { cn } from "@/lib/utils";

const WIDTH = 1600;
const HEIGHT = 1000;
const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

export function ChangelogDialog({ close }: { close: () => void }) {
  const [current, setCurrent] = useState(releases[0]);
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="changelog">
        {current ? (
          <ReleaseView
            key={current.id}
            release={current}
            choose={setCurrent}
            close={close}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ReleaseView({
  release,
  choose,
  close,
}: {
  release: Release;
  choose: (release: Release) => void;
  close: () => void;
}) {
  const owner = useIbkr();
  const scroller = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState<string | undefined>(
    release.features[0]?.id,
  );
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const follow = () => {
      const line = root.getBoundingClientRect().top + root.clientHeight * 0.3;
      const sections = [
        ...root.querySelectorAll<HTMLElement>("[data-feature]"),
      ];
      // The last section is too short to ever reach the reading line.
      const atEnd =
        root.scrollTop > 0 &&
        root.scrollTop + root.clientHeight >= root.scrollHeight - 8;
      const current = atEnd
        ? sections.at(-1)
        : sections.findLast((node) => node.getBoundingClientRect().top <= line);
      if (current) setReading(current.dataset.feature);
    };
    root.addEventListener("scroll", follow, { passive: true });
    return () => root.removeEventListener("scroll", follow);
  }, []);
  const show = (id: string) =>
    scroller.current
      ?.querySelector(`[data-feature="${id}"]`)
      ?.scrollIntoView({ block: "start" });
  return (
    <>
      <aside className="changelog-side">
        <div>
          <DialogDescription>
            What’s new · {day.format(new Date(release.date))}
          </DialogDescription>
          <DialogTitle className="display-title">{release.title}</DialogTitle>
        </div>
        <nav aria-label="In this release">
          {[
            ...release.features.map(({ id, title }) => [id, title] as const),
            ["also", "Smaller changes"] as const,
          ].map(([id, title]) => (
            <button
              key={id}
              type="button"
              aria-current={reading === id || undefined}
              onClick={() => show(id)}
            >
              {title}
            </button>
          ))}
        </nav>
        {releases.length > 1 ? (
          <nav aria-label="Releases">
            {releases.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={item.id === release.id || undefined}
                onClick={() => choose(item)}
              >
                {item.title}
                <small>{day.format(new Date(item.date))}</small>
              </button>
            ))}
          </nav>
        ) : null}
      </aside>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area needs the keyboard */}
      <div ref={scroller} className="changelog-body" tabIndex={0}>
        {release.features.map((feature) => (
          <section key={feature.id} data-feature={feature.id}>
            <header>
              <div>
                <h3>{feature.title}</h3>
                <p>{feature.body}</p>
              </div>
              {feature.open ? (
                <a href={`/#${feature.open}`} onClick={close}>
                  Try it <ArrowRight aria-hidden />
                </a>
              ) : null}
            </header>
            {feature.media ? <Media media={feature.media} /> : null}
          </section>
        ))}
        <section data-feature="also">
          <h3>Smaller changes</h3>
          <ul>
            {release.also.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {owner && release.ownerOnly?.length ? (
            <>
              <h3>On your account only</h3>
              <ul>
                {release.ownerOnly.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      </div>
    </>
  );
}

function Media({ media }: { media: ChangelogMedia }) {
  const src = `/changelog/${media.file}`;
  return (
    <figure className="changelog-media">
      {media.kind === "clip" ? (
        <Clip src={src} alt={media.alt} />
      ) : (
        <Image
          src={`${src}.jpg`}
          alt={media.alt}
          width={WIDTH}
          height={HEIGHT}
          unoptimized
        />
      )}
    </figure>
  );
}

/** A silent loop that runs only while it is on screen, and never by itself for people who asked for less motion. */
function Clip({ src, alt }: { src: string; alt: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [playing, setPlaying] = useState(false);
  const stopped = useRef(false);
  useEffect(() => {
    const node = video.current;
    if (!node) return;
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) node.pause();
        else if (!still && !stopped.current)
          void node.play().catch(() => undefined);
      },
      { threshold: 0.35 },
    );
    watch.observe(node);
    return () => watch.disconnect();
  }, [still]);
  const toggle = () => {
    const node = video.current;
    if (!node) return;
    stopped.current = !node.paused;
    if (node.paused) void node.play().catch(() => undefined);
    else node.pause();
  };
  return (
    <>
      <video
        ref={video}
        src={`${src}.mp4`}
        poster={`${src}.jpg`}
        width={WIDTH}
        height={HEIGHT}
        aria-label={alt}
        muted
        loop
        playsInline
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <button
        type="button"
        className={cn("changelog-play", playing && "is-playing")}
        aria-label={playing ? "Pause clip" : "Play clip"}
        onClick={toggle}
      >
        {playing ? <Pause aria-hidden /> : <Play aria-hidden />}
      </button>
    </>
  );
}
