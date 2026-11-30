import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// The card title is the page's h2, so headings written in the text sit below it.
// react-markdown passes its syntax node as a prop; left on the element it would end up as an attribute.
const heading = (tag: "h3" | "h4" | "h5") => function Heading({ node, ...props }: { node?: unknown } & React.ComponentProps<"h3">) {
  void node;
  const Tag = tag;
  return <Tag {...props} />;
};

const components: Components = {
  h1: heading("h3"), h2: heading("h3"), h3: heading("h4"), h4: heading("h5"), h5: heading("h5"), h6: heading("h5"),
  a: ({ node, ...props }) => { void node; return <a {...props} target="_blank" rel="noopener noreferrer" />; },
};

/** Announcement text as Markdown. Raw HTML is shown as literal text, never as markup, unsafe link targets are emptied by react-markdown, and images are not embedded. */
export function AnnouncementMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} disallowedElements={["img"]} unwrapDisallowed>
      {text}
    </ReactMarkdown>
  );
}
