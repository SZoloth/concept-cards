import { z } from "zod";

// A glossary entry. Cards carry their own (`terms`); a tutoring session can pin more for its whole topic.
// The app underlines each term where card text uses it and explains it on hover, focus or tap, with no fetch.
const t = (max: number) => z.string().min(1).max(max);
export const term = z.object({
  term: t(40).describe("the word or phrase as the card writes it (\"DNS lookup\"); matched without case, whole words only"),
  aliases: z.array(t(40)).max(4).optional().describe("other spellings the card uses for the same thing (\"name lookup\"); one word for one meaning, so keep these rare"),
  plain: t(160).describe("what it means in plain words a newcomer knows, one or two short sentences, no other jargon"),
  example: t(200).describe("one concrete case: who does what on an ordinary Tuesday morning"),
  why: t(160).optional().describe("why it matters on this card: how it changes the answer"),
  contrast: t(120).optional().describe("the thing it is easy to confuse it with, and the difference"),
});
export type Term = z.infer<typeof term>;
export { spellings, matcher, lookup, mergeTerms } from "./glossary.ts";
export const terms = z.array(term).max(12);
