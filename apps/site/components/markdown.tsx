import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

export function Markdown({ content }: { content: string }) {
  return (
    <div className="article">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[
          [rehypeRaw, { passThrough: ["math", "inlineMath"] }],
          rehypeKatex,
          rehypeHighlight,
        ]}
        components={{
          table: ({ node: _node, ...props }) => (
            <div className="scroll">
              <table {...props} />
            </div>
          ),
          // Posts embed images of any size from any host.
          img: ({ node: _node, alt, ...props }) => (
            <img alt={alt ?? ""} loading="lazy" {...props} />
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
