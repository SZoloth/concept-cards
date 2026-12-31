import { Fragment, type ReactNode } from "react";
import { TermText } from "./terms.tsx";

// Card text is data from a model, so it never goes through innerHTML.
// Supports paragraphs (blank line), `code`, **bold** and *em*.
const TOKEN = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
const CODE = /(`[^`]+`)/g;

/** literal: text about code, where a * is a glob or a pointer, so only `code` is marked. */
export function Inline({ text, literal = false }: { text: string; literal?: boolean }) {
  return (
    <>
      {text.split(literal ? CODE : TOKEN).map((part, i) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2)
          return <code key={i} className={`box-decoration-clone rounded-[5px] bg-raised px-[5px] py-px font-mono text-[0.86em] ${literal ? "" : "text-fg"}`}>{part.slice(1, -1)}</code>;
        if (literal) return <Fragment key={i}>{part}</Fragment>;
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4)
          return <strong key={i} className="font-semibold text-fg"><TermText text={part.slice(2, -2)} /></strong>;
        if (part.startsWith("*") && part.endsWith("*") && part.length > 2) return <em key={i}><TermText text={part.slice(1, -1)} /></em>;
        return <Fragment key={i}><TermText text={part} /></Fragment>;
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
