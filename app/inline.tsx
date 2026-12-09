import { Fragment, type ReactNode } from "react";

// Card text is data from a model, so it never goes through innerHTML.
// Supports paragraphs (blank line), `code`, **bold** and *em*.
const TOKEN = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;

export function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(TOKEN).map((part, i) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2)
          return <code key={i} className="rounded-[5px] bg-raised px-[5px] py-px font-mono text-[0.86em] text-fg">{part.slice(1, -1)}</code>;
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4)
          return <strong key={i} className="font-semibold text-fg">{part.slice(2, -2)}</strong>;
        if (part.startsWith("*") && part.endsWith("*") && part.length > 2) return <em key={i}>{part.slice(1, -1)}</em>;
        return <Fragment key={i}>{part}</Fragment>;
      })}
    </>
  );
}

export function Prose({ text, className = "" }: { text: string; className?: string }): ReactNode {
  return text.split(/\n\s*\n/).map((p, i) => (
    <p key={i} className={`wrap-pretty ${className}`}>
      <Inline text={p.trim()} />
    </p>
  ));
}
