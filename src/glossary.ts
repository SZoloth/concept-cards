// Glossary lookups with no schema library, so the app bundle stays small. The schema is in terms.ts.
export type Term = { term: string; aliases?: string[]; plain: string; example: string; why?: string; contrast?: string };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every spelling of every term, longest first so "HRIS migration" wins over "HRIS". */
export function spellings(list: Term[]): { text: string; term: Term }[] {
  return list.flatMap((tm) => [tm.term, ...(tm.aliases ?? [])].map((text) => ({ text, term: tm }))).sort((a, b) => b.text.length - a.text.length);
}

/** A regex that finds any spelling as a whole word (letters, digits and & join words: "E&O", "V1"; a hyphen splits them: "mid-HRIS"; a plural s or es still matches). */
export function matcher(list: Term[]): RegExp | null {
  const all = spellings(list);
  if (!all.length) return null;
  return new RegExp(`(?<![\\w&])(${all.map((s) => escape(s.text)).join("|")})(?:s|es)?(?![\\w&])`, "gi");
}

/** Find a term by any of its spellings. */
export function lookup(list: Term[], text: string): Term | undefined {
  const k = text.trim().toLowerCase();
  return list.find((tm) => [tm.term, ...(tm.aliases ?? [])].some((s) => s.toLowerCase() === k));
}

/** Merge glossaries; the first entry for a term wins (a card's own terms before its topic's). */
export function mergeTerms(...lists: (Term[] | undefined)[]): Term[] {
  const out: Term[] = [];
  for (const tm of lists.flat()) if (tm && !out.some((o) => o.term.toLowerCase() === tm.term.toLowerCase())) out.push(tm);
  return out;
}

/** A card's glossary: its own terms, then the ones its tutoring session pinned for the topic, then terms other cards
 *  in the topic gloss, so a word is underlined wherever the topic explains it. A borrowed term drops its why: why is
 *  about the card that wrote it. */
export function cardGlossary(card: { terms?: Term[] }, pinned: Term[] | undefined, topicCards: { terms?: Term[] }[]): Term[] {
  const borrowed = topicCards.flatMap((c) => (c === card ? [] : c.terms ?? [])).map(({ why: _, ...t }) => t);
  return mergeTerms(card.terms, pinned, borrowed);
}
