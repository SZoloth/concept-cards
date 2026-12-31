import type { MapRow } from "../src/code/types.ts";

/** A path cut from the front, so the file's own name always shows. */
export function shortPath(file: string, max = 48): string {
  const parts = file.split("/");
  let cut = false;
  while (parts.length > 1 && parts.join("/").length > max) { parts.shift(); cut = true; }
  return (cut ? "…/" : "") + parts.join("/");
}

/** Drops the indentation every line shares, so nested code starts at the edge of a narrow pane. */
export function undent(text: string): string {
  const lines = text.split("\n");
  const indents = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0]);
  if (!indents.length) return text;
  const shared = indents.reduce((a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(0, i); });
  return lines.map((l) => (l.startsWith(shared) ? l.slice(shared.length) : l.trimStart())).join("\n");
}

/** A question in two parts: the situation, then what is asked about it, from the first sentence that ends in a question mark. */
export function splitAsk(ask: string): [string, string] {
  const parts = ask.split(/(?<=[.!?]["”)`]?)\s+(?=["“`(]?[A-Z])/);
  const at = parts.findIndex((p) => /\?["”)`]?$/.test(p));
  return at > 0 ? [parts.slice(0, at).join(" "), parts.slice(at).join(" ")] : ["", ask];
}

const share = (r: MapRow) => r.explained / r.checks;
/** Files no one has explained first (most checks first), then the least explained. */
export const mapOrder = (rows: MapRow[]) =>
  [...rows].sort((a, b) => Number(a.explained > 0) - Number(b.explained > 0) || share(a) - share(b) || b.checks - a.checks || a.file.localeCompare(b.file));

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
export const count = (k: number, word: string) => `${WORDS[k] ?? k} ${word}${k === 1 ? "" : "s"}`;

export function mapHeadline(rows: MapRow[]): [string, string] {
  const none = rows.filter((r) => !r.explained).length, some = rows.length - none;
  if (!rows.length) return ["No checks yet.", ""];
  if (!none) return ["Someone has explained every file.", ""];
  return [`${count(none, "file")} no one has explained.`, some ? `Someone has explained ${count(some, "other").toLowerCase()}.` : ""];
}
