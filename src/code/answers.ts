import { randomUUID } from "node:crypto";
import { z } from "zod";
import { loadDeck } from "../deck.ts";
import { codeAnsweredToday, statusOf } from "../schedule.ts";
import { appendMark, appendReview, loadReviews, WORDS_MAX } from "../store.ts";
import { openModel, UnreadableReply } from "./model.ts";
import { grade, gradePrompt } from "./prompts.ts";
import { command } from "./run.ts";
import { CODE_DAILY_CAP } from "./schedule.ts";
import { HOLD_MS, loadCodeChecks } from "./store.ts";
import { codeFlag, type CodeGrade, type Question } from "./types.ts";

// What a developer said in their own words, how it compares with the proved answer, and where that is kept.

/** One try and one more when the reply can't be read. The screen gives up after 90 seconds. */
const TRY_MS = 40_000;
/** Null when no model could grade it, and the developer marks it themselves. */
export async function gradeWords(q: Question, words: string): Promise<CodeGrade> {
  const end = performance.now() + 2 * TRY_MS;
  try {
    return await openModel({ own: (cmd, input, ms) => command(cmd, input, Math.min(ms, TRY_MS)) }, { calls: 2, left: () => end - performance.now() }).ask(gradePrompt(q, words), grade);
  } catch (e) {
    console.error(`concept-cards: could not grade an answer: ${e instanceof UnreadableReply ? "the reply made no sense, twice" : (e as Error).message}`);
    return null;
  }
}

type Reply = { status: number; body: { ok: boolean; saved?: boolean; grade?: CodeGrade; error?: string } };
const refuse = (status: number, error: string): Reply => ({ status, body: { ok: false, error } });
const given = codeFlag.pick({ id: true, variant: true }).extend({ review: z.string().min(8).max(64), ms: z.number().int().min(0).max(86_400_000) });
const answered = given.extend({ words: z.string().trim().min(1).max(WORDS_MAX).nullable() });
const marked = given.extend({ verdict: z.enum(["right", "wrong"]) });

/** Answers that reached this server, saved or not, by review id: a flag needs one, and a mark takes its words from here.
 *  Only in memory, so after a restart an answer nobody graded is given again. */
const arrived = new Map<string, { id: string; variant: number; words: string | null }>();
const grading = new Map<string, Promise<CodeGrade>>();
export const hasAnswered = (id: string, variant: number) => [...arrived.values()].some((a) => a.id === id && a.variant === variant) || loadReviews().some((r) => r.cardId === id && (r.variant ?? 0) === variant);

/** Saves an answer when it counts now: its question is the one being asked, new or due, and there is room today. */
function save(a: z.infer<typeof given>, now: Date, more: { verdict: "right" | "partly" | "wrong"; by: "model" | "self"; words?: string; got?: string; missed?: string } | null): "saved" | "not due" | "full" | "no grade" {
  const { cards, reviews } = loadDeck(now), st = statusOf(a.id, reviews);
  const shown = (cards.find((c) => c.id === a.id)?.spec.elements.check?.props as { again: boolean } | undefined)?.again ? 1 : 0;
  if (a.variant !== shown || !(st.kind === "new" || (st.kind === "scheduled" && st.due <= now))) return "not due";
  if (codeAnsweredToday(reviews, now) >= CODE_DAILY_CAP) return "full";
  if (!more) return "no grade";
  appendReview({ id: a.review, cardId: a.id, at: now.toISOString(), rating: more.verdict === "right" ? 3 : 1, mode: st.kind === "new" ? "learn" : "review", misconception: null, ms: a.ms, variant: a.variant, ...more });
  return "saved";
}
const outcome = (s: ReturnType<typeof save>, more: { grade?: CodeGrade }): Reply =>
  s === "full" ? { status: 429, body: { ok: false, error: "today's code checks are done", saved: false, ...more } } : { status: 200, body: { ok: true, saved: s === "saved", ...more } };

/** POST /api/code-answer. Sent twice (a refresh, a dropped connection), it gives the stored grade, and never saves twice. */
export async function answerCode(raw: unknown): Promise<Reply> {
  const p = answered.safeParse(raw);
  if (!p.success) return refuse(400, `send {id, variant: 0 or 1, review, words: 1 to ${WORDS_MAX} characters or null, ms}`);
  const a = p.data, q = loadCodeChecks().checks.find((c) => c.id === a.id)?.questions[a.variant];
  if (!q) return refuse(400, `no code check "${a.id}" with question ${a.variant}`);
  const stored = (): Reply | null => {
    const r = loadReviews().find((x) => x.id === a.review);
    if (!r) return null;
    return r.cardId === a.id && r.verdict ? { status: 200, body: { ok: true, saved: true, grade: { verdict: r.verdict, got: r.got ?? "", missed: r.missed ?? "" } } } : refuse(400, "that review id belongs to another answer");
  };
  const before = stored();
  if (before) return before;
  arrived.set(a.review, { id: a.id, variant: a.variant, words: a.words });
  if (arrived.size > 200) arrived.delete(arrived.keys().next().value!);
  if (a.words !== null && !grading.has(a.review)) grading.set(a.review, gradeWords(q, a.words).finally(() => grading.delete(a.review)));
  const g: CodeGrade = a.words === null ? { verdict: "wrong", got: "", missed: "" } : await grading.get(a.review)!;
  return stored() ?? outcome(save(a, new Date(), g && { ...g, by: "model", ...(a.words === null ? {} : { words: a.words }) }), { grade: g });
}

/** POST /api/code-mark. A grade of their own for an answer nobody graded, or in place of one they disagree with. The
 *  review keeps its line; the latest mark wins. Only for an hour: after that a right answer may already be shared. */
export function markCode(raw: unknown): Reply {
  const p = marked.safeParse(raw);
  if (!p.success) return refuse(400, 'send {review, id, variant: 0 or 1, ms, verdict: "right" or "wrong"}');
  const m = p.data, now = new Date(), r = loadReviews().find((x) => x.id === m.review);
  if (!loadCodeChecks().checks.find((c) => c.id === m.id)?.questions[m.variant] || (r && r.cardId !== m.id)) return refuse(400, `no code check "${m.id}" with that question and answer`);
  if (!r) { const words = arrived.get(m.review)?.words; return outcome(save(m, now, { verdict: m.verdict, by: "self", ...(words ? { words } : {}) }), {}); }
  if (now.getTime() - Date.parse(r.at) > HOLD_MS) return refuse(409, "that answer is over an hour old");
  appendMark({ id: randomUUID(), at: now.toISOString(), cardId: m.id, marks: r.id, verdict: m.verdict });
  return outcome("saved", {});
}
