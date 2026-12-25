import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Comments } from "@/components/comments";
import { Markdown } from "@/components/markdown";
import { Links, Section } from "@/components/section";
import { Views } from "@/components/views";
import { getContent } from "@/lib/content";
import { formatDate } from "@/lib/format";
import { pageMetadata } from "@/lib/metadata";

type Props = { params: Promise<{ slug: string }> };

export async function generateStaticParams() {
  const { posts } = await getContent();
  return posts.map((post) => ({ slug: post.slug }));
}

async function find(params: Props["params"]) {
  const { slug } = await params;
  const { posts } = await getContent();
  return posts.find((post) => post.slug === slug);
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const post = await find(params);
  if (!post) return { title: "Not found" };
  return pageMetadata({
    title: post.title,
    description: post.excerpt,
    path: `/blog/${post.slug}`,
    type: "article",
  });
}

export default async function PostPage({ params }: Props) {
  const post = await find(params);
  if (!post) notFound();

  return (
    <article className="page">
      <header>
        <Link className="back" href="/blog">
          Writing
        </Link>
        <h1 className="long">{post.title}</h1>
        <p className="meta">
          <time dateTime={post.createdAt}>{formatDate(post.createdAt)}</time>
          <span className="num">{post.timeToRead} min read</span>
          <Views postId={post._id} />
        </p>
      </header>
      <Section id="post" title={post.tags?.slice(0, 3).join(", ") || "Post"}>
        <Markdown content={post.content} />
      </Section>
      {post.references && post.references.length > 0 ? (
        <Section id="references" title="References">
          <Links links={post.references} />
        </Section>
      ) : null}
      <Section id="comments" title="Comments">
        <Comments postId={post._id} />
      </Section>
    </article>
  );
}
