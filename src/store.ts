import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, appendFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { parseCard, type Card } from "./card.ts";

// Files are the database: one JSON file per card, one append-only log of reviews.
// Anything here can be read with cat, diffed with git, and rebuilt by replaying.
export const root = () => process.env.CONCEPT_CARDS_DIR ?? join(homedir(), ".local/share/concept-cards");
const cardsDir = () => join(root(), "cards");
const reviewsPath = () => join(root(), "reviews.jsonl");

export const review = z.object({
  id: z.string().min(8),
  cardId: z.string(),
  at: z.iso.datetime(),
  rating: z.union([z.literal(1), z.literal(3)]).describe("FSRS Again=1, Good=3"),
  mode: z.enum(["learn", "review"]),
  optionIndex: z.number().int().min(0).optional(),
  misconception: z.string().nullable(),
});
export type Review = z.infer<typeof review>;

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
  for (const line of readFileSync(reviewsPath(), "utf8").split("\n")) {
    if (!line.trim()) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line); // a crash mid-append can leave one torn line; skip it, keep the rest
    } catch {
      continue;
    }
    const r = review.safeParse(raw);
    if (!r.success || seen.has(r.data.id)) continue;
    seen.add(r.data.id);
    out.push(r.data);
  }
  return out;
}

export function appendReview(r: Review): void {
  mkdirSync(root(), { recursive: true });
  const path = reviewsPath();
  // If a crash left a torn last line, start on a fresh line so this record stays whole.
  const torn = existsSync(path) && !readFileSync(path, "utf8").endsWith("\n") && readFileSync(path, "utf8").length > 0;
  appendFileSync(path, (torn ? "\n" : "") + JSON.stringify(review.parse(r)) + "\n");
}
