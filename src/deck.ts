import { loadCards, loadReviews } from "./store.ts";
import { loadSignals } from "./signals.ts";
import { listSessions } from "./session.ts";
import { loadCodeChecks, loadFlags } from "./code/store.ts";
import { codeCards } from "./code/schedule.ts";
import { termCards, termNudges } from "./termcards.ts";

/** Everything the learner can review: the stored cards, the term cards derived from glossaries and signals, and code checks.
 *  reviews includes the nudges a miss gives the terms behind it; they are replayed, never written. */
export function loadDeck(now = new Date()) {
  const { cards, invalid } = loadCards();
  const sessions = listSessions();
  const signals = loadSignals();
  const raw = loadReviews();
  const terms = termCards(cards, sessions, signals, raw);
  const stored = loadCodeChecks();
  const code = codeCards(stored.checks, raw, loadFlags(), now);
  const closed = [...code.closed].map((id) => ({ id: `closed-${id}`, cardId: id, at: now.toISOString(), rating: 3 as const, mode: "review" as const, misconception: null, closed: true as const }));
  return { cards: [...cards, ...terms, ...code.cards], invalid: [...invalid, ...stored.invalid], reviews: [...raw, ...termNudges(terms, raw), ...closed], sessions, signals };
}
