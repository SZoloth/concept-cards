import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseCard, type Card } from "./card.ts";
import { root } from "./root.ts";
import { VERDICTS } from "./code/types.ts";

// Files are the database: one JSON file per card, one append-only log of reviews.
// Anything here can be read with cat, diffed with git, and rebuilt by replaying.
export { root };
const cardsDir = () => join(root(), "cards");
const reviewsPath = () => join(root(), "reviews.jsonl");

/** The longest answer in someone's own words. */
export const WORDS_MAX = 1000;

export const review = z.object({
  id: z.string().min(8),
  cardId: z.string(),
  at: z.iso.datetime(),
  rating: z.union([z.literal(1), z.literal(3)]).describe("FSRS Again=1, Good=3"),
  mode: z.enum(["learn", "review"]),
  optionIndex: z.number().int().min(0).optional(),
  misconception: z.string().nullable(),
  ms: z.number().int().min(0).max(86_400_000).optional().describe("time from seeing the question to answering it (code checks)"),
  variant: z.number().int().min(0).max(1).optional().describe("which of a code check's questions was answered, from 0"),
  verdict: z.enum(VERDICTS).optional().describe("how an answer in the developer's own words compares with the proved one (code checks)"),
  by: z.enum(["model", "self"]).optional().describe("who gave the verdict: the model that graded it, or the developer"),
  words: z.string().max(WORDS_MAX).optional().describe("what they answered. It stays in this folder: nothing shared or reported holds it"),
  got: z.string().max(300).optional(),
  missed: z.string().max(300).optional(),
  guessed: z.boolean().optional().describe("set on replay from a guess record, never written: the learner said a right answer was a guess"),
});
export type Review = z.infer<typeof review>;

// A guess record marks an earlier right answer as a guess. The log stays append-only: the review keeps its line,
// and replay schedules it as a miss, so a lucky pick can't promote the card. An undo record takes a guess back;
// for each review the latest record wins.
export const guess = z.object({ id: z.string().min(8), at: z.iso.datetime(), cardId: z.string(), of: z.string().min(8), undo: z.literal(true).optional() });
export type Guess = z.infer<typeof guess>;

// A mark is the developer's own verdict on a code check they answered. It names the review it is about, whose line stays
// as it was; the latest mark wins on replay.
const mark = z.object({ id: z.string().min(8), at: z.iso.datetime(), cardId: z.string(), marks: z.string().min(8), verdict: z.enum(["right", "wrong"]) });
export type Mark = z.infer<typeof mark>;
export const appendMark = (m: Mark) => appendLine(reviewsPath(), JSON.stringify(mark.parse(m)));

export type Loaded = { cards: Card[]; invalid: { file: string; errors: string[] }[] };

export function loadCards(): Loaded {
  const dir = cardsDir();
  if (!existsSync(dir)) return { cards: [], invalid: [] };
  const out: Loaded = { cards: [], invalid: [] };
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(dir, file), "utf8"));
    } catch (e) {
      out.invalid.push({ file, errors: [`not JSON: ${(e as Error).message}`] });
      continue;
    }
    let r: ReturnType<typeof parseCard>;
    try {
      r = parseCard(raw, { strict: false }); // one bad file must never take down the deck
    } catch (e) {
      r = { ok: false, errors: [`validator crashed: ${(e as Error).message}`] };
    }
    if (r.ok) out.cards.push(r.card);
    else out.invalid.push({ file, errors: r.errors });
  }
  return out;
}

export type AddOutcome = "created" | "unchanged" | "replaced";

// Idempotent: writing the same card twice is a no-op; a different card under the
// same id needs an explicit replace so a regeneration never silently clobbers one.
export function writeCard(card: Card, replace: boolean): AddOutcome {
  mkdirSync(cardsDir(), { recursive: true });
  const path = join(cardsDir(), `${card.id}.json`);
  const next = JSON.stringify(card, null, 2) + "\n";
  const existed = existsSync(path);
  if (existed) {
    if (readFileSync(path, "utf8") === next) return "unchanged";
    if (!replace) throw new Error(`card "${card.id}" exists with different content; pass --replace`);
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, next);
  renameSync(tmp, path);
  return existed ? "replaced" : "created";
}

export function loadReviews(): Review[] {
  if (!existsSync(reviewsPath())) return [];
  const seen = new Set<string>();
  const out: Review[] = [];
  const guesses: Guess[] = [], marks: Mark[] = [];
  for (const line of readFileSync(reviewsPath(), "utf8").split("\n")) {
    if (!line.trim()) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line); // a crash mid-append can leave one torn line; skip it, keep the rest
    } catch {
      continue;
    }
    const g = guess.safeParse(raw);
    if (g.success && "of" in (raw as object)) { guesses.push(g.data); continue; }
    const m = mark.safeParse(raw);
    if (m.success) { marks.push(m.data); continue; }
    const r = review.safeParse(raw);
    if (!r.success || seen.has(r.data.id)) continue;
    seen.add(r.data.id);
    const { guessed: _, ...plain } = r.data; // only a guess record can set it
    out.push(plain);
  }
  for (const g of guesses) {
    const r = out.find((x) => x.id === g.of && x.cardId === g.cardId);
    if (!r || r.rating !== 3 || r.verdict) continue; // a code check has its own marks
    if (g.undo) delete r.guessed;
    else r.guessed = true;
  }
  for (const m of marks) {
    const r = out.find((x) => x.id === m.marks && x.cardId === m.cardId);
    if (r) Object.assign(r, { verdict: m.verdict, by: "self", rating: m.verdict === "right" ? 3 : 1 });
  }
  return out;
}

/** Guess records an undo took back: each one followed, later in the log, by an undo on the same review.
 *  A later relabel of that review (a new record) never revives an undone one. */
export function withdrawnGuesses(): Set<string> {
  const out = new Set<string>();
  if (!existsSync(reviewsPath())) return out;
  const open = new Map<string, string[]>(); // review id -> guess record ids not yet undone
  for (const line of readFileSync(reviewsPath(), "utf8").split("\n")) {
    let raw: unknown;
    try { raw = JSON.parse(line); } catch { continue; }
    const g = guess.safeParse(raw);
    if (!g.success || !("of" in (raw as object))) continue;
    if (g.data.undo) { (open.get(g.data.of) ?? []).forEach((id) => out.add(id)); open.delete(g.data.of); }
    else open.set(g.data.of, [...(open.get(g.data.of) ?? []), g.data.id]);
  }
  return out;
}

export function appendGuess(g: Guess): void {
  appendLine(reviewsPath(), JSON.stringify(guess.parse(g)));
}

function appendLine(path: string, line: string) {
  mkdirSync(root(), { recursive: true });
  const torn = existsSync(path) && readFileSync(path, "utf8").length > 0 && !readFileSync(path, "utf8").endsWith("\n");
  appendFileSync(path, (torn ? "\n" : "") + line + "\n");
}

// If a crash left a torn last line, appendLine starts on a fresh line so this record stays whole.
export function appendReview(r: Review): void {
  const { guessed: _, ...line } = review.parse(r);
  appendLine(reviewsPath(), JSON.stringify(line));
}
