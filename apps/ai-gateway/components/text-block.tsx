import { cn } from "@repo/ui/utils";

const FENCE = /^```([^\n`]*)\n([\s\S]*?)(?:\n```[ \t]*$|$(?![\s\S]))/gm;

interface Block {
  code: boolean;
  language: string;
  text: string;
}

function blocks(text: string): Block[] {
  const result: Block[] = [];
  let at = 0;
  for (const match of text.matchAll(FENCE)) {
    if (match.index > at)
      result.push({
        code: false,
        language: "",
        text: text.slice(at, match.index).trim(),
      });
    result.push({
      code: true,
      language: match[1]?.trim() ?? "",
      text: match[2] ?? "",
    });
    at = match.index + match[0].length;
  }
  if (at < text.length)
    result.push({ code: false, language: "", text: text.slice(at).trim() });
  return result.filter((block) => block.code || block.text !== "");
}

/**
 * What a caller or a model wrote. It is untrusted, and the shared markdown
 * renderer loads remote images, so it stays text; only code fences are set
 * apart.
 */
export function TextBlock({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-2.5", className)}>
      {blocks(text).map((block, index) =>
        block.code ? (
          <pre
            key={index}
            className="overflow-x-auto rounded-md bg-surface/70 px-3 py-2 font-mono text-xs leading-relaxed text-accent-strong"
          >
            {block.text}
          </pre>
        ) : (
          <p
            key={index}
            className="text-[13px] leading-relaxed break-words whitespace-pre-wrap text-accent-strong"
          >
            {block.text}
          </p>
        ),
      )}
    </div>
  );
}
