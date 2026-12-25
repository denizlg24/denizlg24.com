import { PostList } from "@/components/post-list";
import { getContent } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Writing",
  description:
    "Notes on software, infrastructure and work by Deniz Lopes Güneş.",
  path: "/blog",
});

export default async function BlogPage() {
  const { posts } = await getContent();
  return (
    <div className="page">
      <header>
        <h1>Writing</h1>
      </header>
      <div className="section">
        <h2>{posts.length} posts</h2>
        <div>
          <PostList posts={posts} excerpts />
        </div>
      </div>
    </div>
  );
}
