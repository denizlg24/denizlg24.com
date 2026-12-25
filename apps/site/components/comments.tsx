"use client";

import { type FormEvent, useCallback, useEffect, useState } from "react";
import { getCommenter, rememberCommenter } from "@/lib/commenter";
import { formatDate } from "@/lib/format";

interface Comment {
  _id: string;
  authorName: string;
  content: string;
  isApproved: boolean;
  createdAt: string;
}

const MAX_DEPTH = 2;

async function loadComments(postId: string, parentId?: string) {
  const query = new URLSearchParams({ blogId: postId });
  if (parentId) query.set("parentId", parentId);
  const session = getCommenter()?.sessionId;
  if (session) query.set("sessionId", session);
  const response = await fetch(`/api/blog/comments?${query}`);
  if (!response.ok) throw new Error(`Comments answered ${response.status}`);
  const data: { comments: Comment[] } = await response.json();
  return data.comments;
}

function CommentForm({
  postId,
  parentId,
  onPosted,
}: {
  postId: string;
  parentId?: string;
  onPosted: () => void;
}) {
  const [state, setState] = useState<"idle" | "sending" | "failed">("idle");
  const [name, setName] = useState("");
  useEffect(() => setName(getCommenter()?.name ?? ""), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const content = String(new FormData(form).get("content")).trim();
    const commenter = rememberCommenter(name.trim() || "Anonymous");
    setState("sending");
    try {
      const response = await fetch("/api/blog/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          blogId: postId,
          commentId: parentId,
          authorName: commenter.name,
          sessionId: commenter.sessionId,
          content,
        }),
      });
      if (!response.ok) throw new Error(`Comment answered ${response.status}`);
      form.reset();
      setState("idle");
      onPosted();
    } catch {
      setState("failed");
    }
  }

  return (
    <form className="form" onSubmit={submit}>
      <label>
        {parentId ? "Reply" : "Comment"}
        <textarea name="content" required minLength={2} maxLength={5000} />
      </label>
      <label>
        Name
        <input
          autoComplete="name"
          maxLength={100}
          placeholder="Anonymous"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      {state === "failed" ? (
        <p className="fail" role="alert">
          The comment was not posted. Please try again.
        </p>
      ) : null}
      <button type="submit" className="button" disabled={state === "sending"}>
        {state === "sending" ? "Posting" : "Post"}
      </button>
    </form>
  );
}

function Thread({
  postId,
  comment,
  depth,
}: {
  postId: string;
  comment: Comment;
  depth: number;
}) {
  const [replies, setReplies] = useState<Comment[]>([]);
  const [replying, setReplying] = useState(false);

  const refresh = useCallback(() => {
    loadComments(postId, comment._id).then(setReplies, () => setReplies([]));
  }, [postId, comment._id]);
  useEffect(refresh, [refresh]);

  return (
    <li>
      <p className="who">
        <b>{comment.authorName}</b>
        <time dateTime={comment.createdAt}>
          {formatDate(comment.createdAt)}
        </time>
        {comment.isApproved ? null : <span>Waiting for approval</span>}
      </p>
      <p className="text">{comment.content}</p>
      {depth < MAX_DEPTH ? (
        <button
          type="button"
          className="plain"
          aria-expanded={replying}
          onClick={() => setReplying((open) => !open)}
        >
          Reply
        </button>
      ) : null}
      {replying ? (
        <CommentForm
          postId={postId}
          parentId={comment._id}
          onPosted={() => {
            setReplying(false);
            refresh();
          }}
        />
      ) : null}
      {replies.length > 0 ? (
        <ol className="thread">
          {replies.map((reply) => (
            <Thread
              key={reply._id}
              postId={postId}
              comment={reply}
              depth={depth + 1}
            />
          ))}
        </ol>
      ) : null}
    </li>
  );
}

export function Comments({ postId }: { postId: string }) {
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(() => {
    loadComments(postId).then(
      (loaded) => {
        setComments(loaded);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [postId]);
  useEffect(refresh, [refresh]);

  return (
    <>
      <CommentForm postId={postId} onPosted={refresh} />
      {failed ? <p className="note">Comments could not be loaded.</p> : null}
      {comments && comments.length > 0 ? (
        <ol className="thread">
          {comments.map((comment) => (
            <Thread
              key={comment._id}
              postId={postId}
              comment={comment}
              depth={0}
            />
          ))}
        </ol>
      ) : null}
    </>
  );
}
