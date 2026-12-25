import { Markdown } from "@/components/markdown";
import { Section } from "@/components/section";
import { Waveform } from "@/components/waveform";
import { getContent } from "@/lib/content";
import { formatDate } from "@/lib/format";
import { getContributions, getRecentCommits } from "@/lib/github";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Now",
  description: "What Deniz Lopes Güneş is working on.",
  path: "/now",
});

export default async function NowPage() {
  const [{ now }, contributions, commits] = await Promise.all([
    getContent(),
    getContributions(),
    getRecentCommits(),
  ]);

  return (
    <div className="page">
      <header>
        <h1>Now</h1>
      </header>
      {contributions ? (
        <section className="section wide" aria-label="Contributions">
          <Waveform days={contributions.days} total={contributions.total} />
        </section>
      ) : null}
      {now?.content ? (
        <Section id="note" title={formatDate(now.updatedAt)}>
          <Markdown content={now.content} />
        </Section>
      ) : null}
      {commits.length > 0 ? (
        <Section id="commits" title="Latest commits">
          <ol className="rows">
            {commits.map((commit) => (
              <li key={commit.oid} className="entry">
                <time className="when" dateTime={commit.committedDate}>
                  {formatDate(commit.committedDate)}
                </time>
                <div>
                  <h3>
                    <a href={commit.url} rel="noopener">
                      {commit.messageHeadline}
                    </a>
                  </h3>
                  <p>{commit.repoName}</p>
                </div>
              </li>
            ))}
          </ol>
        </Section>
      ) : null}
    </div>
  );
}
