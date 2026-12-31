// The try-it page shows strangers' changes, so it has to show the change itself: the opening of its description and its diff.

export type DiffLine = { sign: "+" | "-" | " "; text: string; line?: number };
export type Hunk = { context: string; lines: DiffLine[] };
export type DiffFile = { path: string; hunks: Hunk[] };

/** A unified diff's files and hunks. Each hunk header says how many lines follow, so a removed "-- x" is never read as a file header. */
export function parseDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let old = "", left = 0, right = 0, at = 0;
  const name = (s: string) => s.slice(4).split("\t")[0]!.replace(/^"|"$/g, "").replace(/^[ab]\//, "");
  for (const raw of diff.split("\n")) {
    const l = raw.replace(/\r$/, "");
    const hunk = files.at(-1)?.hunks.at(-1);
    if (left > 0 || right > 0) {
      const sign = l[0] === "+" || l[0] === "-" ? l[0] : " ";
      if (l[0] === "\\") continue;
      hunk!.lines.push({ sign, text: l.slice(1), ...(sign === "-" ? {} : { line: at++ }) });
      if (sign !== "+") left--;
      if (sign !== "-") right--;
      continue;
    }
    const h = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(l);
    if (h && files.length) {
      left = Number(h[1] ?? 1); at = Number(h[2]); right = Number(h[3] ?? 1);
      files.at(-1)!.hunks.push({ context: h[4]!, lines: [] });
    } else if (l.startsWith("--- ")) old = name(l);
    else if (l.startsWith("+++ ")) files.push({ path: name(l) === "/dev/null" ? old : name(l), hunks: [] });
  }
  return files.filter((f) => f.hunks.length);
}

/** Lines a diff may have before it folds, and how many the folded part keeps. */
export const FOLD = 40;
/** Lines kept above the one that decides, so it shows before the box scrolls on a phone. */
const ABOVE = 8;
type Area = { file: string; symbol?: string; line: { file: string; start: number } };

/** The part of a long diff the check is about: the hunk in its file that holds the deciding line, else its symbol, else the first. Null when nothing needs folding. */
export function fold(files: DiffFile[], area: Area): DiffFile[] | null {
  const size = files.reduce((n, f) => n + f.hunks.reduce((m, h) => m + h.lines.length, 0), 0);
  const file = files.find((f) => f.path === area.file) ?? files[0];
  if (!file || size <= FOLD) return null;
  const decides = (l: DiffLine) => area.line.file === file.path && l.line === area.line.start;
  const names = (l: DiffLine) => !!area.symbol && l.text.includes(area.symbol);
  const hunk = file.hunks.find((h) => h.lines.some(decides)) ?? file.hunks.find((h) => h.lines.some(names) || (!!area.symbol && h.context.includes(area.symbol))) ?? file.hunks[0]!;
  const target = Math.max(0, hunk.lines.findIndex(hunk.lines.some(decides) ? decides : names));
  const from = Math.max(0, Math.min(target - ABOVE, hunk.lines.length - FOLD));
  return [{ path: file.path, hunks: [{ ...hunk, lines: hunk.lines.slice(from, from + FOLD) }] }];
}

const ABOUT_MAX = 600;
/** The first paragraphs of a pull request's description, as plain text: no headings, code blocks, images, comments, or sign-off lines that name people. */
export function opening(md: string, title: string): string {
  const plain = md.replace(/\r/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, "\n").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/<\/?(?:details|summary|br|p|div|span|img|a|b|i|em|strong|sub|sup|kbd|picture|source|table|t[rdh]|[uo]l|li|h[1-6])\b[^>\n]*>/gi, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  const kept = plain.split("\n").filter((l) => !/^\s*(#{1,6}\s|[-=]{3,}\s*$|[\w-]+-by:\s)/i.test(l)).join("\n");
  // A line that starts a list item keeps its break; other single breaks are only wrapping.
  const paragraphs = kept.split(/\n\s*\n/).map((p) => p.trim().replace(/\n(?!\s*(?:[-*+]|\d+[.)])\s)\s*/g, " ")).filter((p) => p && p !== title.trim());
  let out = "";
  for (const p of paragraphs) {
    const next = out ? `${out}\n\n${p}` : p;
    if (next.length <= ABOUT_MAX) { out = next; continue; }
    return out || `${p.slice(0, ABOUT_MAX).replace(/\s+\S*$/, "")}…`;
  }
  return out;
}
