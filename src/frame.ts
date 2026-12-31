import { Script } from "node:vm";

// What an Interactive beat's HTML may hold. The app runs it in a sandboxed frame with no network and no access to the
// page (app/frame.tsx), so these rules don't keep the learner safe: they tell the author what would silently fail there.

export type FrameIssue = { level: "error" | "warn"; message: string };

const CONTROL = /<(?:button|input|select|details)\b|\bon(?:click|input|change|pointer\w+|mouse\w+|touch\w+|key\w+)\s*=|addEventListener\(\s*["'`](?:click|input|change|pointer|mouse|touch|key)/i;
const TAGS = /<(iframe|frame|object|embed|link|meta|base|form|audio|video|portal)\b/i;
const URLS = /\b(?:https?|wss?|ftp):\/\/(?!www\.w3\.org\/)[^\s"'`)<]*|(?:src|href)\s*=\s*["']?\/\/[^\s"'>]*/i;
const NETWORK = /\b(fetch|XMLHttpRequest|WebSocket|WebTransport|EventSource|sendBeacon|RTCPeerConnection|importScripts|import)\s*\(/;
const BLOCKED = /\b(localStorage|sessionStorage|indexedDB|document\.cookie|window\.open|new Function)\b|(?<![.\w])(eval|alert|confirm|prompt)\s*\(/;
const LEAVES = /\blocation\s*(?:\.href)?\s*=(?!=)|\blocation\.(?:assign|replace|reload)\b|\b(?:parent|top)\.postMessage\b/;

const scripts = (html: string) => [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].map((m) => ({ attrs: m[1]!, code: m[2]! }));

export function frameIssues(html: string): FrameIssue[] {
  const out: FrameIssue[] = [];
  const error = (message: string) => out.push({ level: "error", message });
  const warn = (message: string) => out.push({ level: "warn", message });
  const tag = html.match(TAGS)?.[1];
  if (tag) error(`<${tag}> does nothing in the sandbox; fix: remove it`);
  const url = html.match(URLS)?.[0];
  if (url) error(`"${url.slice(0, 60)}" needs the network, which the sandbox blocks; fix: put everything inline`);
  const net = html.match(NETWORK)?.[1];
  if (net) error(`${net}() needs the network, which the sandbox blocks; fix: compute it in the script`);
  const blocked = html.match(BLOCKED);
  if (blocked) error(`${blocked[1] ?? blocked[2]} is blocked in the sandbox; fix: keep state in variables and show messages in the drawing`);
  if (LEAVES.test(html)) error("the drawing must not navigate or post messages; fix: remove it");
  if (/\d[dsl]?vh\b/.test(html)) error("vh units measure the frame, whose height follows its content, so it can grow without end; fix: use px, or a viewBox on an SVG");
  if (!CONTROL.test(html)) error("the learner can only look at this drawing; fix: add a slider, a button or something to drag");
  if ((html.match(/<script\b/gi)?.length ?? 0) !== scripts(html).length) error("a <script> is not closed; fix: end it with </script>");
  for (const { attrs, code } of scripts(html)) {
    if (/\bsrc\s*=/i.test(attrs)) { error("a script with src can't load; fix: put its code inline"); continue; }
    const type = attrs.match(/\btype\s*=\s*["']?([^"'\s>]*)/i)?.[1]?.toLowerCase() ?? "";
    if (!["", "module", "text/javascript"].includes(type)) continue; // data the script reads
    // Parsed, never run. A module may use top-level await, which a classic script may not.
    try { new Script(type === "module" ? `(async()=>{${code}\n})` : code); } catch (e) { error(`its script doesn't parse: ${(e as Error).message}`); }
  }
  if (/#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![\w-])(?<!\(#\w*)(?!\s*[{.:>~+]|["'`]\s*\))|\b(?:rgb|hsl)a?\(/i.test(html)) warn("a fixed color won't follow the light and dark themes; use the tokens: var(--fg), var(--fg-2), var(--fg-3), var(--line-strong), var(--accent), var(--right), var(--wrong)");
  if (/requestAnimationFrame|setInterval/.test(html) && !/prefers-reduced-motion/.test(html)) warn("it moves by itself; check matchMedia(\"(prefers-reduced-motion: reduce)\") and jump to the end state when it matches");
  if (/\bfillText\s*\(/.test(html)) warn("text on a canvas can't be read aloud or checked for size; use SVG or HTML text");
  return out;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", minus: "−", times: "×", middot: "·", rarr: "→" };
/** The words an Interactive's markup shows, one block per line. Text its script writes later is not here. */
export const frameText = (html: string): string => html
  .replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "\n")
  .replace(/<\/?(?:b|i|em|strong|span|code|sub|sup|a|tspan|output)\b[^>]*>/gi, "")
  .replace(/<[^>]+>/g, "\n")
  .replace(/&(\w+);/g, (m, n) => ENTITIES[n] ?? m)
  .split("\n").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
