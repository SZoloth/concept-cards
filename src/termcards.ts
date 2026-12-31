import type { Card } from "./card.ts";
import type { Review } from "./store.ts";
import type { Signal } from "./signals.ts";
import { lookup, matcher, mergeTerms, type Term } from "./glossary.ts";
import { fields } from "./style.ts";
import { slug } from "./session.ts";

// Term cards are derived, never stored: a glossary term the learner flagged in calibration or looked up becomes a
// one-screen card that asks what the term means where a card uses it. The schedule replays reviews like any card's.
// Readable slugs plus a hash of the exact topic and term, so "C" and "C++" (or two long topics that slug alike)
// never share an id, and with it a review history. One grammar for making and checking ids.
const part = (x: string) => slug(x).slice(0, 40).replace(/-+$/, "") || "x";
const hash = (x: string) => {
  let h = 2166136261;
  for (const ch of x) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
  return (h >>> 0).toString(36).padStart(7, "0");
};
export const termId = (topic: string, term: string) => `term--${part(topic)}--${part(term)}-${hash(`${topic}\u0000${term.toLowerCase()}`)}`;
const TERM_ID = /^term--[a-z0-9]+(?:-[a-z0-9]+)*--[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isTermId = (id: string) => TERM_ID.test(id);

export type TermCheckProps = {
  term: string;
  /** Other spellings, so the sentence can light the term however the card wrote it. */
  aliases?: string[];
  sentence?: string;
  from?: string;
  /** Empty when no other meaning exists to choose from: then the card asks for recall and a self-rating. */
  options: { text: string; correct: boolean; term?: string }[];
  plain: string;
  example: string;
  why?: string;
  contrast?: string;
};

const topicOf = (c: Card) => c.topic ?? c.domain;
const sentences = (text: string) => text.replace(/\*\*|`/g, "").split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
const uses = (card: Card, re: RegExp) => fields(card).some((f) => { re.lastIndex = 0; return re.test(f.text); });

const STOP = new Set(["the", "and", "for", "with", "from", "into", "not", "of", "a", "an", "to", "in", "on", "or"]);
/** The words of a term and its aliases, lowercased, without the small ones that join phrases. */
const words = (t: Term) => [t.term, ...(t.aliases ?? [])].flatMap((x) => x.toLowerCase().split(/[^\p{L}\p{N}&]+/u)).filter((w) => w && !STOP.has(w));
const mentions = (text: string, t: Term) => { const re = matcher([t])!; re.lastIndex = 0; return re.test(text); };

// Stable per term, so the distractors don't change between visits.
const rank = (seed: string) => {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
};

/** The first sentence on a card in the topic that uses the term: questions and setups first, then explanations. */
function sentenceFor(cards: Card[], re: RegExp): { sentence: string; from: string } | undefined {
  for (const kind of ["instruction", "explanation"] as const) {
    for (const c of cards) {
      for (const f of fields(c)) {
        if (f.kind !== kind || f.at === "correct" || f.at.startsWith("misconceptions.")) continue;
        const s = sentences(f.text).find((x) => { re.lastIndex = 0; return re.test(x) && x.length <= 200; });
        if (s) return { sentence: s, from: c.concept };
      }
    }
  }
  return undefined;
}

export function termCards(concepts: Card[], pinned: { topic: string; terms: Term[] }[], signals: Signal[], reviews: Review[]): Card[] {
  const topics = [...new Set([...concepts.map(topicOf), ...pinned.map((p) => p.topic)])];
  const glossaries = new Map(topics.map((t) => [t, mergeTerms(pinned.find((p) => p.topic === t)?.terms, ...concepts.filter((c) => topicOf(c) === t).map((c) => c.terms))]));
  const reviewed = new Set(reviews.map((r) => r.cardId));
  const out: Card[] = [];
  for (const [topic, glossary] of glossaries) {
    // When each term first became a card: flagged in calibration, or looked up on a card or in the pane.
    const since = new Map<Term, string>();
    const mark = (tm: Term | undefined, at: string) => { if (tm && (!since.has(tm) || at < since.get(tm)!)) since.set(tm, at); };
    for (const s of signals) {
      if (s.topic !== topic) continue;
      // Replayed in log order: a later "known" takes the card back, a later "unclear" brings it again.
      if (s.type === "calibrate") {
        s.known.forEach((k) => { const tm = lookup(glossary, k); if (tm) since.delete(tm); });
        s.unclear.forEach((u) => mark(lookup(glossary, u), s.at));
      }
      if (s.type === "ask") mark(lookup(glossary, s.phrase) ?? lookup(glossary, s.phrase.replace(/s$/i, "")) ?? lookup(glossary, s.phrase.replace(/es$/i, "")), s.at);
    }
    // A term card with reviews stays even if the signals that made it are gone.
    for (const tm of glossary) if (!since.has(tm) && reviewed.has(termId(topic, tm.term))) since.set(tm, new Date(0).toISOString());
    const inTopic = concepts.filter((c) => topicOf(c) === topic).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    for (const [tm, at] of since) {
      const id = termId(topic, tm.term);
      const re = matcher([tm])!;
      // Distractors: up to three other meanings from the same topic.
      const others = [...glossary.filter((o) => o !== tm), ...[...glossaries].filter(([t]) => t !== topic).flatMap(([, g]) => g)]
        .filter((o) => o.plain !== tm.plain && o.term.toLowerCase() !== tm.term.toLowerCase());
      // The term's own family first, because a stranger's meaning is easy to rule out by its words: terms that
      // share a word with it, then the ones its contrast names, then the rest of the topic.
      const family = (o: Term) => (words(o).some((w) => words(tm).includes(w)) ? 0 : tm.contrast && mentions(tm.contrast, o) ? 1 : 2);
      const same = others.filter((o) => glossary.includes(o)).sort((a, b) => family(a) - family(b) || rank(id + a.term) - rank(id + b.term));
      const rest = others.filter((o) => !glossary.includes(o)).sort((a, b) => rank(id + a.term) - rank(id + b.term));
      // Another topic's meaning is easy to rule out, so it only tops a thin topic up to two distractors.
      // With no other meaning anywhere, the card asks for recall instead: think of it, then see it and say if you knew.
      const distractors = mergeTerms(same.slice(0, 3), rest.slice(0, Math.max(0, 2 - same.length)));
      const where = sentenceFor(inTopic, re);
      const props: TermCheckProps = {
        term: tm.term,
        ...(tm.aliases?.length ? { aliases: tm.aliases } : {}),
        ...(where ? { sentence: where.sentence, from: where.from } : {}),
        options: distractors.length ? [{ text: tm.plain, correct: true }, ...distractors.map((d) => ({ text: d.plain, correct: false, term: d.term }))] : [],
        plain: tm.plain,
        example: tm.example,
        ...(tm.why ? { why: tm.why } : {}),
        ...(tm.contrast ? { contrast: tm.contrast } : {}),
      };
      out.push({
        id,
        kind: "term",
        usedBy: inTopic.filter((c) => uses(c, re)).map((c) => c.id),
        concept: tm.term,
        domain: "term",
        topic,
        misconceptions: [],
        correct: tm.plain,
        evidence: { quote: "", source: "" },
        sources: [],
        createdAt: at,
        // The card glosses every other term in its topic, never the one it asks about.
        terms: glossary.filter((o) => o !== tm),
        spec: { root: "card", elements: { card: { type: "Beats", props: {}, children: ["check"] }, check: { type: "TermCheck", props: props as unknown as Record<string, unknown> } } },
      });
    }
  }
  return out;
}

/** closed marks a code check with no fair question left; like a nudge it is replayed, never written. */
export type Replay = Review & { nudge?: true; closed?: true };

/** A miss (or a guess) on a card that uses a term makes that term card due again, from the time of the miss. */
export function termNudges(terms: Card[], reviews: Review[]): Replay[] {
  const by = new Map<string, Card[]>();
  for (const t of terms) for (const c of t.usedBy ?? []) by.set(c, [...(by.get(c) ?? []), t]);
  const reviewed = new Set(reviews.map((r) => r.cardId));
  // A term with no answer of its own starts when it became a card: an older miss isn't news about a term nobody asked about yet.
  return reviews.flatMap((r) => (r.rating === 1 || r.guessed ? (by.get(r.cardId) ?? []).filter((t) => reviewed.has(t.id) || r.at >= t.createdAt).map((t) => ({ id: `nudge-${r.id}-${t.id}`, cardId: t.id, at: r.at, rating: 1 as const, mode: "review" as const, misconception: null, nudge: true as const })) : []));
}

/** Prerequisites first: each card's term cards come just before it, wherever they were in the list. */
export function prerequisitesFirst(list: Card[]): Card[] {
  const out: Card[] = [];
  const placed = new Set<string>();
  const put = (c: Card) => { if (!placed.has(c.id)) { placed.add(c.id); out.push(c); } };
  for (const c of list) {
    if (c.kind !== "term") for (const t of list) if (t.kind === "term" && t.usedBy?.includes(c.id)) put(t);
    put(c);
  }
  return out;
}
