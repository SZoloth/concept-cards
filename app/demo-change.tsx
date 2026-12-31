import { useMemo, useState } from "react";
import type { RunCheckProps } from "../src/code/types.ts";
import { undent } from "./code-text.ts";
import { CodeBox, Path } from "./code.tsx";
import { fold, parseDiff, type DiffFile, type DiffLine } from "./demo-diff.ts";
import { Prose } from "./inline.tsx";

const LINE = { "+": { Tag: "ins", tone: "text-accent" }, "-": { Tag: "del", tone: "text-fg-3" }, " ": { Tag: "span", tone: "text-fg-2" } } as const;

/** The change, for someone who didn't ship it: how its author described it, then what it did. */
export function Change({ about, diff, check }: { about?: string; diff?: string; check: RunCheckProps }) {
  const files = useMemo(() => parseDiff(diff ?? ""), [diff]);
  const part = useMemo(() => fold(files, check), [files, check]);
  const [whole, setWhole] = useState(false);
  const shown = part && !whole ? part : files;
  return (
    <div className="mb-10">
      {about && <div className="mb-5 space-y-3"><Prose text={about} className="whitespace-pre-line text-[15px] leading-snug text-fg-2 [overflow-wrap:anywhere]" /></div>}
      <div className="space-y-5">{shown.map((f) => <FileDiff key={f.path} file={f} named={shown.length > 1 || f.path !== check.file} />)}</div>
      {part && (
        <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)} className="press mt-3 min-h-9 rounded-full px-3 text-[14px] text-fg-2 shadow-[inset_0_0_0_1px_var(--line-strong)] hover:text-fg">
          {whole ? "Show only this part" : "Show the whole change"}
        </button>
      )}
    </div>
  );
}

const GAP: DiffLine = { sign: " ", text: "⋯" };
function FileDiff({ file, named }: { file: DiffFile; named: boolean }) {
  const lines = file.hunks.flatMap((h, i) => {
    const text = undent(h.lines.map((l) => l.text).join("\n")).split("\n");
    return [...(i ? [GAP] : []), ...h.lines.map((l, n) => ({ ...l, text: text[n]! }))];
  });
  return (
    <div>
      {named && <p title={file.path} className="mb-2 font-mono text-[12px] leading-snug text-fg-3 [overflow-wrap:anywhere]"><Path file={file.path} /></p>}
      <CodeBox gutter={lines.map((l) => l.sign)} label={`Changes to ${file.path}`}>
        {lines.map((l, i) => { const { Tag, tone } = LINE[l.sign]; return <Tag key={i} className={`block no-underline ${tone}`}>{l.text || " "}</Tag>; })}
      </CodeBox>
    </div>
  );
}
