import { matcher, type Term } from "./terms.ts";
import { frameText } from "./frame.ts";
import type { Deeper } from "./deeper.ts";

// The authoring standard: about 80% ASD-STE100 (Simplified Technical English). Short sentences, one act
// per sentence, active voice, and no domain term the learner hasn't been given. The 20% slack: a warning
// may stand when strict STE would blur the nuance; an error may not.
// depth: the closed "Go deeper" text, which the learner opens because they want the long version.
export const LIMITS = { instruction: 20, explanation: 25, depth: 35 } as const;
const HARD = 1.5; // past 1.5x the limit a sentence is an error, not a judgment call

// Words that look like jargon (capitals inside, or a letter-digit code) but every adult reader knows.
const COMMON = new Set("AI API APIs US USA UK EU OK CEO CFO CTO COO VP HR IT PM PR TV ID IDs URL PDF PDFs FAQ UI UX Q1 Q2 Q3 Q4 PhD MBA SaaS iPhone iOS macOS GPS CPU GPU RAM USB SMS DNA NASA JSON HTML CSS HTTP HTTPS SQL TL DR".split(" "));
// A plural of a common word is common too ("AIs", "CEOs").
const common = (w: string) => COMMON.has(w) || (w.endsWith("s") && COMMON.has(w.slice(0, -1)));
// All-caps emphasis ("Commit to ONE path") is a plain word said loudly, not a term. Kept short on purpose.
const SHOUTED = new Set("ONE NOT ALL ANY NEVER ALWAYS ONLY NO YES NOW NEW".split(" "));
// Capitals inside a word (AcmeHR, HRIS), letters joined by & (E&O), a letter-digit code (V1), or digits inside letters (B2B).
const JARGON = /(?<![\w&])(?:[A-Z]+\d+[A-Za-z][A-Za-z0-9]*|[A-Z][A-Za-z]*[A-Z][A-Za-z0-9]*|[A-Z]+&[A-Z]+|[A-Z]\d+)(?![\w&])/g;

export type Issue = { level: "error" | "warn"; at: string; message: string };
type Field = { at: string; text: string; kind: keyof typeof LIMITS };

const sentences = (text: string) => text.replace(/\*\*|`/g, "").split(/(?<=[.!?])\s+|\n+|;\s+|\s+—\s+/).map((s) => s.trim()).filter(Boolean);
const words = (s: string) => s.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;

/** The prose a card shows, by field. The learner's own words (Claim.quote, evidence) are theirs, so they are not linted. */
export function fields(card: { correct: string; misconceptions?: { id: string; statement: string }[]; spec: { root: string; elements: Record<string, { type: string; props: any }> }; retests?: any[]; scenario?: { title: string; steps: { text: string }[] }; deeper?: Deeper }): Field[] {
  const out: Field[] = [{ at: "correct", text: card.correct, kind: "explanation" }];
  card.misconceptions?.forEach((m) => out.push({ at: `misconceptions.${m.id}`, text: m.statement, kind: "explanation" }));
  // Props here are the raw card, so read only what is really a string.
  const ins = (at: string, text: unknown) => typeof text === "string" && text && out.push({ at, text, kind: "instruction" });
  const exp = (at: string, text: unknown) => typeof text === "string" && text && out.push({ at, text, kind: "explanation" });
  const list = (v: unknown): any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
  const choice = (at: string, p: any) => {
    ins(`${at}.question`, p.question);
    list(p.options).forEach((o: any, i: number) => { ins(`${at}.options.${i}.text`, o.text); exp(`${at}.options.${i}.why`, o.why); });
  };
  for (const [k, e] of Object.entries(card.spec.elements)) {
    const p = e.props ?? {};
    const at = `${k} (${e.type})`;
    if (e.type === "Choice") choice(at, p);
    ins(`${at}.setup`, p.setup);
    ins(`${at}.prompt`, p.prompt);
    if (e.type === "Guess") ins(`${at}.question`, p.question);
    ins(`${at}.ask.question`, p.ask?.question);
    exp(`${at}.ask.wrong`, p.ask?.wrong);
    for (const f of ["explain", "reveal", "statement", "detail", "caption"]) exp(`${at}.${f}`, p[f]);
    if (e.type !== "Interactive") list(p.steps).forEach((s: any, i: number) => exp(`${at}.steps.${i}.body`, s.body ?? s.note));
    if (e.type === "Interactive") {
      exp(`${at}.alt`, p.alt);
      list(p.steps).forEach((s: any, i: number) => typeof s.body === "string" && out.push({ at: `${at}.steps.${i}.body`, text: s.body, kind: "depth" }));
      if (typeof p.html === "string") frameText(p.html).split("\n").forEach((x) => exp(`${at}.html`, x));
    }
    if (e.type === "Compare") {
      exp(`${at}.a.note`, p.a?.note);
      exp(`${at}.b.note`, p.b?.note);
      list(p.rows).forEach((r: any, i: number) => { exp(`${at}.rows.${i}.a`, r.a); exp(`${at}.rows.${i}.b`, r.b); });
      if (Array.isArray(p.model?.rows)) p.model.rows.forEach((v: unknown, i: number) => exp(`${at}.model.rows.${i}`, v));
    }
  }
  list(card.retests).forEach((r, n) => choice(`retests.${n}`, r));
  exp("scenario.title", card.scenario?.title);
  list(card.scenario?.steps).forEach((s: any, i: number) => exp(`scenario.steps.${i}`, s.text));
  exp("deeper.title", card.deeper?.title);
  card.deeper?.sections.forEach((s, i) => out.push({ at: `deeper.sections.${i}.body`, text: s.body, kind: "depth" }));
  return out;
}

// Props that hold formulas, ids and settings, never words on screen.
const HIDDEN = new Set(["expr", "x", "y", "r", "ry", "x2", "y2", "id", "from", "to", "misconception", "format", "role", "kind", "tone", "scale", "focus", "answer"]);
/** Every string the learner can see on the card, wherever it sits in the props, with where it sits. Source labels are citations: they count as seen terms but are never flagged. */
function shown(card: Parameters<typeof fields>[0] & { concept?: string; scenario?: unknown }): { at: string; text: string; code?: true }[] {
  const out: { at: string; text: string; code?: true }[] = [{ at: "correct", text: card.correct }, { at: "concept", text: card.concept ?? "" }];
  (card.misconceptions ?? []).forEach((m) => out.push({ at: `misconceptions.${m.id}`, text: m.statement }));
  const walk = (v: unknown, at: string, key?: string): void => {
    // Literal code and a Trace's variable names are program text, not words the learner needs glossed.
    if (key === "html" && typeof v === "string") out.push({ at, text: frameText(v) });
    else if (typeof v === "string") { if (!key || !HIDDEN.has(key)) out.push(key === "code" || /\.vars\.\d+\.(name|value)$/.test(at) ? { at, text: v, code: true } : { at, text: v }); }
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}.${i}`, key));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`, k);
  };
  for (const [k, e] of Object.entries(card.spec.elements)) walk(e.props, `${k} (${e.type})`);
  (card.retests ?? []).forEach((r, n) => walk(r, `retests.${n}`));
  walk(card.scenario, "scenario");
  walk(card.deeper, "deeper");
  return out;
}

export function styleIssues(card: Parameters<typeof shown>[0] & { terms?: Term[]; sources?: { label: string }[] }): Issue[] {
  const issues: Issue[] = [];
  const glossed = matcher(card.terms ?? []);
  const unglossed = new Map<string, string>();
  const used = new Set<string>();
  for (const f of fields(card)) {
    for (const s of sentences(f.text)) {
      const n = words(s);
      const max = LIMITS[f.kind];
      if (n > max * HARD) issues.push({ level: "error", at: f.at, message: `${n} words in one sentence (limit ${max}); split it: "${clip(s)}"` });
      else if (n > max) issues.push({ level: "warn", at: f.at, message: `${n} words in one sentence (aim for ${max} or fewer): "${clip(s)}"` });
      // A list of three ("a, b, and c") is fine; clauses joined by semicolons and colons, or 4+ commas, are not.
      const plain = s.replace(/(\d),(\d)/g, "$1$2");
      if ((plain.match(/[;:]/g) ?? []).length >= 2 || (plain.match(/,/g) ?? []).length >= 4) issues.push({ level: "warn", at: f.at, message: `stacked clauses; give each its own sentence: "${clip(s)}"` });
      if (/\b(is|are|was|were|be|been|being)\s+\w+(ed|en)\s+by\b/i.test(s)) issues.push({ level: "warn", at: f.at, message: `passive voice; name who does it first: "${clip(s)}"` });
    }
    // A term counts as glossed where the card's glossary matches it, including inside a longer glossed phrase.
    const covered = f.text.replace(glossed ?? /$^/, (m: string, spelling: unknown) => { used.add((typeof spelling === "string" ? spelling : m).toLowerCase()); return " ".repeat(m.length); });
    for (const m of covered.matchAll(JARGON)) if (!common(m[0]) && !SHOUTED.has(m[0]) && !unglossed.has(m[0])) unglossed.set(m[0], f.at);
  }
  // Every visible string: a title, a label or a stat can hold a term the prose never says. A glossed term counts as
  // used wherever the learner sees it, and an unglossed one is an error wherever it shows.
  if (glossed) for (const x of card.sources ?? []) for (const m of x.label.matchAll(glossed)) used.add(m[1]!.toLowerCase());
  for (const f of shown(card)) {
    if (glossed) for (const m of f.text.matchAll(glossed)) used.add(m[1]!.toLowerCase());
    if (f.code) continue;
    const covered = f.text.replace(glossed ?? /$^/, (m: string) => " ".repeat(m.length));
    for (const m of covered.matchAll(JARGON)) if (!common(m[0]) && !SHOUTED.has(m[0]) && !unglossed.has(m[0])) unglossed.set(m[0], f.at);
  }
  for (const [w, at] of unglossed) issues.push({ level: "error", at, message: `"${w}" looks like a domain term the learner may not know; add it to terms (plain, example) or say it in plain words` });
  for (const tm of card.terms ?? []) {
    if (![tm.term, ...(tm.aliases ?? [])].some((s) => used.has(s.toLowerCase()))) issues.push({ level: "warn", at: `terms.${tm.term}`, message: "this term never appears in the card's text; drop it or use it" });
    for (const s of sentences(tm.plain)) if (words(s) > LIMITS.explanation) issues.push({ level: "warn", at: `terms.${tm.term}.plain`, message: `${words(s)} words in one sentence; a gloss should be short` });
  }
  return issues;
}

const clip = (s: string) => (s.length > 70 ? `${s.slice(0, 67)}...` : s);
