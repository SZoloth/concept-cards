// The deck's order, shared by the deck screen and the queue, so Begin opens the card at the top of the deck.
// Zod-free: the app imports it.
const KINDS = { idea: 0, term: 1, code: 2 };
type Ordered = { id: string; kind?: "term" | "code"; topic?: string; domain?: string; createdAt: string };

/** Idea cards before term cards before code checks, newest first; topics in the order their first card appears (most recent topic first).
 *  `shown` is the set of cards the deck lists under topics (every card but the due ones), which ranks the topics. */
export function deckOrder<T extends Ordered>(cards: T[], shown: Ordered[] = cards): T[] {
  const newest = <U extends Ordered>(list: U[]) => [...list].sort((a, b) => KINDS[a.kind ?? "idea"] - KINDS[b.kind ?? "idea"] || Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const rank = new Map<string | undefined, number>();
  for (const c of newest(shown)) if (!rank.has(c.topic)) rank.set(c.topic, rank.size);
  // Stable: keeps the order within a topic.
  return newest(cards).sort((a, b) => (rank.get(a.topic) ?? rank.size) - (rank.get(b.topic) ?? rank.size));
}

/** A route kept inside one topic: its deck, review and next cards stop where the topic does. */
export const inTopic = (hash: string, topic?: string) => (topic === undefined ? hash : `#/t/${encodeURIComponent(topic)}${hash.slice(1)}`);

/** The topic a route is kept inside, and the route itself. */
export function splitTopic(hash: string): { topic?: string; hash: string } {
  const m = /^#\/t\/([^/]+)(\/.*)?$/.exec(hash);
  if (!m) return { hash };
  try { return { topic: decodeURIComponent(m[1]!), hash: `#${m[2] ?? "/"}` }; } catch { return { hash: "#/" }; }
}

type Queues = { queue: { due: string[] }; topics: Record<string, { due: string[] }> };
/** Whether a card opens as a review (check first). A topic's own queue counts too: `cards due --topic` can list a card
 *  the whole deck's cap leaves out, and it must not open on its lesson. */
export const opensAsReview = (snap: Queues, card: { id: string; topic?: string; domain: string }) =>
  [snap.queue, Object.hasOwn(snap.topics, card.topic ?? card.domain) ? snap.topics[card.topic ?? card.domain] : undefined].some((q) => q?.due.includes(card.id));
