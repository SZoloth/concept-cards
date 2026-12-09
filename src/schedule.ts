import { createEmptyCard, fsrs, Rating, type Card as FsrsCard } from "ts-fsrs";
import type { Card } from "./card.ts";
import type { Review } from "./store.ts";

// Day-scale scheduling: the point is the retest days later, not ten minutes later.
const scheduler = fsrs({ enable_short_term: false, enable_fuzz: false });
export const DAILY_CAP = 5;

export type Status =
  | { kind: "new" }
  | { kind: "scheduled"; due: Date; reps: number; lapses: number; lastMisconception: string | null };

// State is never stored. It is the replay of the review log, so it can't drift.
export function statusOf(cardId: string, reviews: Review[]): Status {
  // Array.prototype.sort is stable, so same-millisecond reviews keep log order.
  const mine = reviews.filter((r) => r.cardId === cardId).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!mine.length) return { kind: "new" };
  let s: FsrsCard = createEmptyCard(new Date(mine[0]!.at));
  for (const r of mine) s = scheduler.next(s, new Date(r.at), r.rating === 1 ? Rating.Again : Rating.Good).card;
  return { kind: "scheduled", due: s.due, reps: s.reps, lapses: s.lapses, lastMisconception: mine.at(-1)!.misconception };
}

const sameLocalDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

export type Queue = { due: Card[]; overflow: number; fresh: Card[]; reviewedToday: number };

export function queue(cards: Card[], reviews: Review[], now: Date): Queue {
  const reviewedToday = new Set(
    reviews.filter((r) => r.mode === "review" && sameLocalDay(new Date(r.at), now)).map((r) => r.cardId),
  ).size;
  const fresh: Card[] = [];
  const dueAll: { card: Card; due: Date }[] = [];
  for (const card of cards) {
    const st = statusOf(card.id, reviews);
    if (st.kind === "new") fresh.push(card);
    else if (st.due <= now) dueAll.push({ card, due: st.due });
  }
  dueAll.sort((a, b) => a.due.getTime() - b.due.getTime());
  const room = Math.max(0, DAILY_CAP - reviewedToday);
  return { due: dueAll.slice(0, room).map((d) => d.card), overflow: Math.max(0, dueAll.length - room), fresh, reviewedToday };
}
