import type { Card } from "../src/card.ts";
import type { CodeGrade } from "../src/code/types.ts";
import type { Answer, GuessOutcome, Mode } from "./beat.ts";

/** Cards whose answer is still on its way to the server; the deck's next-up skips them. */
export const savesInFlight = new Set<string>();

// The review id is the answer's id, made when he picks, so a retry after a dropped connection can't log the
// answer twice, and "I guessed" can point at the review it relabels. Each entry settles to whether it was saved.
const posted = new Map<string, Promise<boolean>>();

export function postReview(cardId: string, mode: Mode, a: Answer) {
  const p = (async () => {
    savesInFlight.add(cardId);
    try {
      return await sendReview(cardId, mode, a);
    } finally {
      savesInFlight.delete(cardId);
      dispatchEvent(new CustomEvent("review-settled"));
    }
  })();
  posted.set(a.id, p);
  return p;
}

/** The answer's review id once the server has saved it; undefined when it was never sent or the server refused it. */
export async function savedReview(a: Answer): Promise<string | undefined> {
  return (await posted.get(a.id)) ? a.id : undefined;
}

async function sendReview(cardId: string, mode: Mode, a: Answer): Promise<boolean> {
  const body = JSON.stringify({ id: a.id, cardId, mode, rating: a.correct ? 3 : 1, optionIndex: a.optionIndex, misconception: a.misconception });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("/api/review", { method: "POST", headers: { "content-type": "application/json" }, body });
      if (res.ok) return true;
      if (res.status === 409) return false; // not due or not new (another pane counted it, or a card opened early): not saved
      if (res.status === 429) { dispatchEvent(new CustomEvent("review-capped")); return false; } // today's cap: not saved, and not a retry
    } catch {}
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  console.error("concept-cards: review not saved", body);
  dispatchEvent(new CustomEvent("review-failed"));
  return false;
}

export const postJson = (path: string, body: unknown, ms?: number) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...(ms ? { signal: AbortSignal.timeout(ms) } : {}) });

export type CodeAnswer = { id: string; variant: 0 | 1; review: string; words: string | null; ms: number };
/** closed: the server counts no answer to this check now, because today's are done or it isn't due. */
export type CodeReply = { grade: CodeGrade; saved: boolean; closed?: "capped" | "early" };
/** The server gives a model 40 s, twice. */
const GRADE_MS = 95_000;
const inFlight = new Map<string, Promise<CodeReply | null>>();

/** Sends the words of a code check and waits for the grade; null when the server never took them. The review id is made when the
 *  learner sends, so a retry, or the same screen opened again, is the same answer. */
export function postWords(a: CodeAnswer): Promise<CodeReply | null> {
  const sent = inFlight.get(a.review);
  if (sent) return sent;
  savesInFlight.add(a.id);
  const p = sendWords(a).finally(() => {
    savesInFlight.delete(a.id);
    dispatchEvent(new CustomEvent("review-settled"));
  });
  inFlight.set(a.review, p);
  p.then((r) => { if (!r) inFlight.delete(a.review); });
  return p;
}

async function sendWords(a: CodeAnswer): Promise<CodeReply | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const started = Date.now();
    try {
      const res = await postJson("/api/code-answer", a, GRADE_MS);
      const body = await res.json().catch(() => ({})) as { grade?: CodeGrade; saved?: boolean };
      if (res.status === 429) return { grade: body.grade ?? null, saved: false, closed: "capped" };
      // A grade that wasn't saved: the check isn't due. No grade and nothing saved: the learner marks it.
      if (res.ok && body.grade !== undefined) return { grade: body.grade, saved: !!body.saved, ...(body.grade && !body.saved ? { closed: "early" as const } : {}) };
      if (res.status < 500) return null;
    } catch {
      if (Date.now() - started >= GRADE_MS) return null;
    }
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  return null;
}

/** The developer's own mark on a code check: there was no grade, or they disagree with it. The latest one wins.
 *  late: a saved answer keeps its result after an hour. */
export async function postMark(a: CodeAnswer, verdict: "right" | "wrong"): Promise<"saved" | "capped" | "early" | "late" | "failed"> {
  try {
    const r = await postJson("/api/code-mark", { review: a.review, id: a.id, variant: a.variant, ms: a.ms, verdict });
    if (!r.ok) return r.status === 429 ? "capped" : r.status === 409 ? "late" : "failed";
    if (!(await r.json()).saved) return "early";
    dispatchEvent(new CustomEvent("review-settled"));
    return "saved";
  } catch {
    return "failed";
  }
}

/** A guess on a saved check relabels its review (the schedule treats it as a miss); otherwise it only tells the tutor.
 *  Undo appends a record that cancels the relabel, inside the same hour. */
export async function postGuessed(cardId: string, a: Answer, question: string, undo = false): Promise<GuessOutcome> {
  const of = await savedReview(a);
  if (undo && !of) return "noted";
  try {
    const r = await postJson("/api/guessed", undo ? { cardId, of, undo: true } : { cardId, of, question });
    if (!r.ok) return "failed";
    dispatchEvent(new CustomEvent("review-settled"));
    return (await r.json()).scheduled ? "scheduled" : "noted";
  } catch {
    return "failed";
  }
}

/** A review rotates through the check and its retests. A retest keeps the check's ask for own words. */
export function reviewCard(card: Card, reps: number): Card {
  const retests = card.retests ?? [];
  const v = reps % (retests.length + 1);
  if (!v) return card;
  const key = card.spec.elements[card.spec.root]!.children!.at(-1)!;
  const el = card.spec.elements[key]!;
  const explain = el.props.explain === true ? { explain: true } : {};
  return { ...card, spec: { ...card.spec, elements: { ...card.spec.elements, [key]: { ...el, props: { ...explain, ...retests[v - 1]!, role: "check" } } } } };
}
