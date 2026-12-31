export type Format = "money" | "int" | "fixed1" | "percent" | "multiple" | "compact";

const compact = (n: number) => Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);

export function fmt(n: number, f: Format | undefined): string {
  switch (f) {
    case "money":
      return Math.abs(n) >= 10_000 ? `$${compact(n)}` : `$${Math.round(n).toLocaleString("en-US")}`;
    case "int":
      return Math.round(n).toLocaleString("en-US");
    case "fixed1":
      return n.toFixed(1);
    case "multiple":
      return `${Number.isInteger(n) ? n : n.toFixed(1)}×`;
    case "percent":
      return `${(n * 100).toFixed(Math.abs(n) < 0.1 ? 1 : 0)}%`;
    default:
      return Math.abs(n) >= 1000 ? compact(n) : Number.isInteger(n) ? String(n) : n.toFixed(2);
  }
}

/** Text as the page shows it: runs of whitespace collapse to one space. Validation compares with the same rule. */
export const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Text for a terminal: a control character from a commit or a program shows as \u001b instead of moving the cursor or
 *  setting the clipboard, and so do the marks that reverse text. Safe on JSON too, where it is the same character. */
// oxlint-disable-next-line no-control-regex -- control characters are what it looks for
export const plain = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
