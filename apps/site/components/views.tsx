"use client";

import { useEffect, useState } from "react";
import { readCookie, writeCookie } from "@/lib/commenter";

const DAY = 86_400;

/** Counts a visitor once a day. */
export function Views({ postId }: { postId: string }) {
  const [views, setViews] = useState<number | null>(null);

  useEffect(() => {
    const cookie = `blog_viewed_${postId}`;
    const seen = readCookie(cookie) !== null;
    const request = seen
      ? fetch(`/api/blog/views?blogId=${postId}`)
      : fetch("/api/blog/views", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ blogId: postId }),
        });
    request
      .then(async (response) => {
        if (!response.ok) return;
        const data: { views: number } = await response.json();
        setViews(data.views);
        if (!seen) writeCookie(cookie, "1", DAY);
      })
      .catch(() => setViews(null));
  }, [postId]);

  if (views === null) return null;
  return (
    <span className="num">
      {views.toLocaleString("en")} {views === 1 ? "view" : "views"}
    </span>
  );
}
