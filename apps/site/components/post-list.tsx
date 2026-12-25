import type { SitePost } from "@repo/schemas/site";
import Link from "next/link";
import { formatDate } from "@/lib/format";

export function PostList({
  posts,
  excerpts = false,
}: {
  posts: SitePost[];
  excerpts?: boolean;
}) {
  return (
    <ol className="rows">
      {posts.map((post) => (
        <li key={post._id} className="entry">
          <time className="when" dateTime={post.createdAt}>
            {formatDate(post.createdAt)}
          </time>
          <div>
            <h3>
              <Link href={`/blog/${post.slug}`}>{post.title}</Link>
            </h3>
            {excerpts ? <p>{post.excerpt}</p> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
