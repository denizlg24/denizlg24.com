export const revalidate = 2592000; // Revalidate every 30 days

import { ArrowLeft, ExternalLink } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { QuestBeacon } from "@/components/looks/game/game-layer";
import { MarkdownRenderer } from "@/components/markdown-renderer";
import { DocLinks, DocPage } from "@/components/simple/doc";
import { getActiveBlogs, getBlogBySlug } from "@/lib/blog";
import { BlogViewCounter } from "./components/blog-view-counter";
import { CommentsSection } from "./components/comments-section";
import { ShareButton } from "./components/share-button";
export async function generateStaticParams() {
  const blogs = await getActiveBlogs();

  return blogs.map((blog) => ({
    slug: blog.slug,
  }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const blog = await getBlogBySlug(slug);
  if (!blog) {
    return {
      title: "Blog Post Not Found",
      description: "The requested blog post does not exist.",
    };
  }
  return {
    title: {
      absolute: `${blog.title} | Deniz Lopes Güneş`,
    },
    description: blog.excerpt,
    openGraph: {
      title: `${blog.title} | Deniz Lopes Güneş`,
      description: blog.excerpt,
      url: `https://denizlg24.com/blog/${blog.slug}`,
      type: "article",
      locale: "en_US",
      siteName: "Deniz Lopes Güneş Portfolio",
    },
    twitter: {
      card: "summary_large_image",
      title: `${blog.title} | Deniz Lopes Güneş`,
      description: blog.excerpt,
    },
  };
}

export default async function BlogPostPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const blog = await getBlogBySlug(slug);
  if (!blog) {
    notFound();
  }

  const formatDate = (date: Date) => {
    return new Date(date).toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  };

  const references = blog.references ?? [];

  return (
    <>
      <QuestBeacon path={`/blog/${slug}`} />
      <main className="look-simple:hidden">
        <article className="mx-auto w-full max-w-6xl px-4 pt-4 pb-16">
          <header className="border-b border-border pb-10">
            <Link
              href="/blog"
              className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground hover:text-accent-strong"
            >
              <ArrowLeft className="size-3.5" aria-hidden />
              writing
            </Link>
            <p className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
              <time dateTime={new Date(blog.createdAt).toISOString()}>
                {formatDate(blog.createdAt)}
              </time>
              <span aria-hidden>·</span>
              <span>{blog.timeToRead} min read</span>
              <span aria-hidden>·</span>
              <BlogViewCounter blogId={blog._id} />
            </p>
            <h1 className="mt-4 max-w-4xl font-calistoga text-4xl text-balance text-accent-strong sm:text-6xl">
              {blog.title}
            </h1>
            <p className="mt-6 max-w-3xl text-lg leading-relaxed text-muted-foreground">
              {blog.excerpt}
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              {(blog.tags ?? []).map((tag) => (
                <span key={tag} className="text-accent-strong">
                  #{tag}
                </span>
              ))}
              <span className="ml-auto">
                <ShareButton
                  url={`https://denizlg24.com/blog/${blog.slug}`}
                  title={`I've just read "${blog.title}" on Deniz Lopes Güneş's blog and I think you should check it out too!\n\nCheck it out here: `}
                />
              </span>
            </div>
          </header>

          <div className="mt-12 grid gap-10 md:grid-cols-[minmax(0,1fr)_14rem]">
            <div className="prose-container min-w-0 max-w-[72ch]">
              <MarkdownRenderer content={blog.content} />
            </div>
            {references.length > 0 ? (
              <aside className="md:sticky md:top-28 md:self-start">
                <h2 className="flex items-center gap-3 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                  References
                  <span className="h-px flex-1 bg-border" />
                </h2>
                <ul className="mt-3 flex flex-col gap-2 text-sm">
                  {references.map((reference) => (
                    <li key={reference.url}>
                      <a
                        href={reference.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-start gap-1.5 text-accent-strong underline decoration-border underline-offset-4 hover:decoration-accent-strong"
                      >
                        {reference.label}
                        <ExternalLink
                          className="mt-1 size-3 shrink-0"
                          aria-hidden
                        />
                      </a>
                    </li>
                  ))}
                </ul>
              </aside>
            ) : null}
          </div>

          <section className="mt-16 max-w-[72ch] border-t border-border pt-10">
            <CommentsSection blogId={blog._id} />
          </section>
        </article>
      </main>

      <div className="hidden look-simple:block">
        <DocPage>
          <p className="text-sm">
            <Link href="/#writing">← Writing</Link>
          </p>
          <h1 className="mt-6 font-calistoga text-4xl text-accent-strong">
            {blog.title}
          </h1>
          <p className="mt-2 text-xs text-muted-foreground">
            {formatDate(blog.createdAt)} · {blog.timeToRead} min read
          </p>
          <p className="mt-4">{blog.excerpt}</p>
          <div className="mt-8 border-t border-border pt-6">
            <MarkdownRenderer content={blog.content} />
          </div>
          {references.length > 0 ? (
            <div className="mt-8 border-t border-border pt-6">
              <h2 className="font-calistoga text-xl text-accent-strong">
                References
              </h2>
              <DocLinks
                links={references.map((reference) => ({
                  label: reference.label,
                  url: reference.url,
                }))}
              />
            </div>
          ) : null}
        </DocPage>
      </div>
    </>
  );
}
