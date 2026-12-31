// A tutor's reply is one string. The pane shows a numbered run ("1) ... 2) ...") one step to a line, and a URL as a
// link named by its site.
export type Said = string | { url: string; site: string };

export function said(text: string): Said[] {
  const lines = /(^|\s)1\)\s[^]*\s2\)\s/.test(text) ? text.replace(/[ \t]+(?=\d\)\s)/g, "\n") : text;
  return lines.split(/(https?:\/\/(?:\([^\s()]*\)|[^\s()])*(?:\([^\s()]*\)|[^\s().,;:!?\]"'”’]))/).map((part, i) =>
    i % 2 ? { url: part, site: part.replace(/^https?:\/\/(www\.)?/, "").split(/[/?#]/)[0]! } : part).filter((x) => x !== "");
}
