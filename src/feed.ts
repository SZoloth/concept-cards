// The feed's order: due checks, new cards and a few wildcards (cards already learned and not yet due), interleaved,
// with topics taking turns inside each kind. Derived from the snapshot each time, never stored. Zod-free: the app imports it.

export type FeedKind = "due" | "new" | "wild";
export type FeedItem = { id: string; kind: FeedKind };

type FeedCard = { id: string; kind?: "term" | "code"; topic?: string; domain: string };
type FeedStatus = { kind: "new" } | { kind: "done" } | { kind: "scheduled"; due: string | Date };
export type FeedInput = { cards: FeedCard[]; status: Record<string, FeedStatus>; due: string[]; fresh: string[] };

/** New cards a round holds at most (Sam, 2026-12-15: the job is "a new card or two"); Keep going brings the next ones. */
export const NEW_MAX = 3;
/** Wildcards a feed holds at most: enough to keep learned ideas warm without crowding out what is due. */
export const WILD_MAX = 6;
// Two due checks for every new card and every wildcard, so the cards the schedule asks for come first.
const PATTERN: FeedKind[] = ["due", "new", "due", "wild"];

const topicOf = (c: FeedCard) => c.topic ?? c.domain;

/** Topics take turns, each keeping its own order. */
function alternate(ids: string[], topic: (id: string) => string): string[] {
  const lanes = new Map<string, string[]>();
  for (const id of ids) lanes.set(topic(id), [...(lanes.get(topic(id)) ?? []), id]);
  const out: string[] = [];
  for (let round = 0; out.length < ids.length; round++) for (const lane of lanes.values()) if (lane[round]) out.push(lane[round]!);
  return out;
}

/** A shuffle fixed by the seed (the day), so the wildcards stay put while he scrolls and change tomorrow. */
function seeded(ids: string[], seed: string): string[] {
  const score = (id: string) => {
    let h = 2166136261;
    for (const ch of `${seed}:${id}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return h >>> 0;
  };
  return [...ids].sort((a, b) => score(a) - score(b));
}

type Opts = { topic?: string; skip?: ReadonlySet<string>; seed: string; now: Date };

/** Everything the feed may hold, before topics take turns and the wildcards are capped. A wildcard must be due later:
 *  a card due now but over today's cap is the schedule's, and answering it as practice would hide it from review. */
function candidates(input: FeedInput, opts: Opts) {
  // Code checks stay out: the feed is for ideas, and a check needs the reader to stop and read code.
  const byId = new Map(input.cards.filter((c) => c.kind !== "code").map((c) => [c.id, c]));
  const keep = (id: string) => byId.has(id) && !opts.skip?.has(id) && (!opts.topic || topicOf(byId.get(id)!) === opts.topic);
  const due = input.due.filter(keep);
  const fresh = input.fresh.filter(keep);
  const queued = new Set([...input.due, ...input.fresh]);
  const later = (id: string) => { const s = input.status[id]; return s?.kind === "scheduled" && new Date(s.due) > opts.now; };
  const wild = input.cards.filter((c) => !queued.has(c.id) && later(c.id) && keep(c.id)).map((c) => c.id);
  return { byId, due, fresh, wild };
}

export function feedQueue(input: FeedInput, opts: Opts): FeedItem[] {
  const { byId, due, fresh, wild } = candidates(input, opts);
  const topic = (id: string) => topicOf(byId.get(id)!);
  const lists: Record<FeedKind, string[]> = {
    due: alternate(due, topic),
    new: alternate(fresh, topic).slice(0, NEW_MAX),
    wild: alternate(seeded(wild, opts.seed), topic).slice(0, WILD_MAX),
  };
  const out: FeedItem[] = [];
  for (let i = 0; lists.due.length + lists.new.length + lists.wild.length > 0; i++) {
    const kind = PATTERN[i % PATTERN.length]!;
    const id = lists[kind].shift();
    if (id) out.push({ id, kind });
  }
  return out;
}

/** Topics that have something for the feed, due and new first. Taken before the wildcard cap, so a topic whose only
 *  card is a wildcard the mixed feed left out still gets a chip. */
export function feedTopics(input: FeedInput, opts: Omit<Opts, "topic">): string[] {
  const { byId, due, fresh, wild } = candidates(input, opts);
  return [...new Set([...due, ...fresh, ...wild].map((id) => topicOf(byId.get(id)!)))];
}

/** What the feed's end says: another round if one has cards (even after he snoozed this whole round), done once
 *  everything today is answered, nothing when no round ever had a card. */
export function feedEnd({ empty, more }: { empty: boolean; more: boolean }): "more" | "done" | "nothing" {
  return more ? "more" : empty ? "nothing" : "done";
}
