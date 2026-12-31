import { createEmptyCard, fsrs, Rating, type Card as FsrsCard } from "ts-fsrs";
import type { Card } from "./card.ts";
import { prerequisitesFirst, type Replay } from "./termcards.ts";
import { deckOrder } from "./order.ts";
import { CODE_DAILY_CAP, dueAfter, isCodeId } from "./code/schedule.ts";

// Day-scale scheduling: the point is the retest days later, not ten minutes later.
const scheduler = fsrs({ enable_short_term: false, enable_fuzz: false });
export const DAILY_CAP = 5;
/** Term reviews a day, apart from DAILY_CAP: a term card is one quick screen and must not push idea cards to tomorrow. */
export const TERM_DAILY_CAP = 5;
/** New term cards a topic may offer in a day, so a long glossary can't flood the deck. */
export const NEW_TERMS_CAP = 5;

export type Status =
  | { kind: "new" }
  | { kind: "scheduled"; due: Date; reps: number; lapses: number; lastMisconception: string | null }
  /** A code check answered right, or with no fair question left. In no queue. */
  | { kind: "done" };

// State is never stored. It is the replay of the review log, so it can't drift.
export function statusOf(cardId: string, reviews: Replay[]): Status {
  if (isCodeId(cardId)) return codeStatus(cardId, reviews);
  // Array.prototype.sort is stable, so same-millisecond reviews keep log order.
  const mine = reviews.filter((r) => r.cardId === cardId).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const real = mine.filter((r) => !r.nudge);
  // A miss on a card that uses this term, before any answer of its own, makes the term due from that moment.
  // It leaves "new", so the day's new-term cap can't hide it.
  if (!real.length) return mine.length ? { kind: "scheduled", due: new Date(mine[0]!.at), reps: 0, lapses: 0, lastMisconception: null } : { kind: "new" };
  let s: FsrsCard = createEmptyCard(new Date(real[0]!.at));
  // A nudge (a miss on a card that uses this term) makes the card due from that moment, until the next real review.
  let started = false, nudged: Date | null = null;
  for (const r of mine) {
    if (r.nudge) { if (started && (!nudged || new Date(r.at) < nudged)) nudged = new Date(r.at); continue; }
    // A right answer the learner called a guess schedules like a miss: back tomorrow, not in three days.
    s = scheduler.next(s, new Date(r.at), r.rating === 1 || r.guessed ? Rating.Again : Rating.Good).card;
    started = true;
    nudged = null;
  }
  const due = nudged && nudged < s.due ? nudged : s.due;
  return { kind: "scheduled", due, reps: s.reps, lapses: s.lapses, lastMisconception: real.at(-1)!.misconception };
}

/** A right answer finishes a code check; anything else asks again a week later. */
function codeStatus(id: string, reviews: Replay[]): Status {
  const mine = reviews.filter((r) => r.cardId === id);
  if (mine.some((r) => r.closed)) return { kind: "done" };
  const last = mine.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  if (!last) return { kind: "new" };
  if (last.rating === 3) return { kind: "done" };
  return { kind: "scheduled", due: dueAfter(last.at), reps: mine.length, lapses: mine.length, lastMisconception: null };
}

const sameLocalDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** reviewedToday counts idea cards (against DAILY_CAP); termsReviewedToday counts term cards (against TERM_DAILY_CAP). */
/** Term cards first learned today, per topic: they use up that topic's room for new terms (NEW_TERMS_CAP). */
export function newTermsToday(cards: Card[], reviews: Replay[], now: Date): Map<string, number> {
  const termTopic = new Map(cards.filter((c) => c.kind === "term").map((c) => [c.id, c.topic ?? c.domain]));
  const firsts = new Map<string, string>();
  for (const r of reviews) if (!r.nudge && termTopic.has(r.cardId) && (!firsts.has(r.cardId) || r.at < firsts.get(r.cardId)!)) firsts.set(r.cardId, r.at);
  const out = new Map<string, number>();
  for (const [id, at] of firsts) if (sameLocalDay(new Date(at), now)) out.set(termTopic.get(id)!, (out.get(termTopic.get(id)!) ?? 0) + 1);
  return out;
}

/** Code checks have their own allowance, first answers and returns together, and never count as an idea or a term. */
export const codeAnsweredToday = (reviews: Replay[], now: Date) => reviews.filter((r) => isCodeId(r.cardId) && !r.closed && sameLocalDay(new Date(r.at), now)).length;

export type Queue = { due: Card[]; overflow: number; fresh: Card[]; reviewedToday: number; termsReviewedToday: number };

/** `topic` narrows the queue to one topic. The daily counts stay deck-wide, but the room left goes to that topic alone. */
export function queue(cards: Card[], reviews: Replay[], now: Date, topic?: string): Queue {
  const isTerm = new Set(cards.filter((c) => c.kind === "term").map((c) => c.id));
  // Saved reviews, not distinct cards: a nudged term can be reviewed more than once a day, and each time counts.
  const today = reviews.filter((r) => r.mode === "review" && !r.nudge && !isCodeId(r.cardId) && sameLocalDay(new Date(r.at), now));
  const termsReviewedToday = today.filter((r) => isTerm.has(r.cardId)).length;
  const reviewedToday = today.length - termsReviewedToday;
  const fresh: Card[] = [], freshCode: Card[] = [];
  const dueAll: { card: Card; due: Date }[] = [];
  const termTopic = new Map(cards.filter((c) => c.kind === "term").map((c) => [c.id, c.topic ?? c.domain]));
  const newTerms = newTermsToday(cards, reviews, now);
  for (const card of cards) {
    if (topic !== undefined && (card.topic ?? card.domain) !== topic) continue;
    const st = statusOf(card.id, reviews);
    if (st.kind === "done") continue;
    if (st.kind === "new") {
      if (card.kind === "code") { freshCode.push(card); continue; }
      if (card.kind === "term") {
        const t = termTopic.get(card.id)!;
        if ((newTerms.get(t) ?? 0) >= NEW_TERMS_CAP) continue;
        newTerms.set(t, (newTerms.get(t) ?? 0) + 1);
      }
      fresh.push(card);
    } else if (st.due <= now) dueAll.push({ card, due: st.due });
  }
  dueAll.sort((a, b) => a.due.getTime() - b.due.getTime());
  // Each kind fills its own daily room, earliest due first; then a term comes before the cards that lean on it
  // (knowledge-space order), in the due list and in the new list.
  const codeRoom = Math.max(0, CODE_DAILY_CAP - codeAnsweredToday(reviews, now));
  const code = dueAll.filter((d) => d.card.kind === "code").slice(0, codeRoom);
  const ideas = dueAll.filter((d) => !d.card.kind), terms = dueAll.filter((d) => d.card.kind === "term");
  const keep = new Set([...ideas.slice(0, Math.max(0, DAILY_CAP - reviewedToday)), ...terms.slice(0, Math.max(0, TERM_DAILY_CAP - termsReviewedToday)), ...code].map((d) => d.card.id));
  const due = prerequisitesFirst(dueAll.filter((d) => keep.has(d.card.id)).map((d) => d.card));
  // New cards in deck order, so Begin opens the card at the top of the deck.
  return { due, overflow: dueAll.length - due.length, fresh: [...prerequisitesFirst(deckOrder(fresh, cards.filter((c) => !due.includes(c)))), ...deckOrder(freshCode).slice(0, codeRoom - code.length)], reviewedToday, termsReviewedToday };
}
