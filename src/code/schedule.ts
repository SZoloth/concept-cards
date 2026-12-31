import type { Review } from "../store.ts";
import type { CodeCheck, CodeFlag, Question, RunCheckProps } from "./types.ts";
import type { Card } from "../card.ts";

// A code check has its own short schedule: a right answer finishes it, anything else asks the next question a week later.
export const isCodeId = (id: string) => id.startsWith("code--");
/** Code checks a day, first tries and returns together, apart from the idea and term allowances. */
export const CODE_DAILY_CAP = 5;
export const RETURN_DAYS = 7;

const missed = (r: Review) => r.rating === 1;
const mine = (id: string, reviews: Review[]) => reviews.filter((r) => r.cardId === id).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

export const dueAfter = (at: string) => new Date(Date.parse(at) + RETURN_DAYS * 86_400_000);

/** What the changed code printed, the same on both runs. */
export const printedBy = (q: Question) => q.runs.find((r) => r.side === "after")!.output;

/** When a check was answered right, or null. */
export function doneAt(id: string, reviews: Review[]): Date | null {
  const last = mine(id, reviews).at(-1);
  return last && !missed(last) ? new Date(last.at) : null;
}

/** Which question to show. The one just answered stays up until the check is due again, so a refresh after a miss can't
 *  swap the screen under the learner. A flagged question is never the next one; null means none is left to ask. */
export function variantOf(check: Pick<CodeCheck, "id" | "questions">, reviews: Review[], flags: CodeFlag[], now: Date): { variant: 0 | 1; closed: boolean } {
  const last = mine(check.id, reviews).at(-1);
  const flagged = (i: number) => flags.some((f) => f.id === check.id && f.variant === i);
  const open = ([0, 1] as const).filter((i) => check.questions[i] && !flagged(i));
  if (!last) return { variant: open[0] ?? 0, closed: !open.length };
  const shown = last.variant === 1 && check.questions[1] ? 1 : 0;
  if (!missed(last)) return { variant: shown, closed: false };
  const next = open.find((i) => i > shown) ?? open.at(-1);
  if (next === undefined) return { variant: shown, closed: true };
  return { variant: dueAfter(last.at) <= now ? next : shown, closed: false };
}

/** The lines of the probe the old code ran that differ from the ones shown, or from its imports when only those do. */
export function oldCall(q: Question): string | undefined {
  if (!q.before) return undefined;
  const lines = (s: string) => { let on = false; const all: { text: string; on: boolean }[] = []; for (const l of s.split("\n")) { const m = /show:(start|end)\s*$/.exec(l); if (m) on = m[1] === "start"; else if (l.trim()) all.push({ text: l.trim(), on }); } return all; };
  const now = new Set(lines(q.probe.source).map((l) => l.text)), was = lines(q.before.source).filter((l) => !now.has(l.text));
  const call = was.some((l) => l.on) ? was.filter((l) => l.on) : was;
  return call.slice(0, 4).map((l) => l.text).join("\n") || undefined;
}

export function codeCards(checks: CodeCheck[], reviews: Review[], flags: CodeFlag[], now: Date): { cards: Card[]; closed: Set<string> } {
  const closed = new Set<string>();
  const cards = checks.map((c): Card => {
    const v = variantOf(c, reviews, flags, now);
    if (v.closed) closed.add(c.id);
    const q = c.questions[v.variant]!, printed = printedBy(q);
    const old = q.runs.find((r) => r.side === "before"), before = old?.ok ? old.output : null, call = oldCall(q);
    const props: RunCheckProps = {
      title: c.title, file: c.area.file, ...(c.area.symbol ? { symbol: c.area.symbol } : {}),
      ask: q.ask, answer: q.answer, why: q.why, code: q.code, printed, line: q.line,
      ...(before !== printed ? { before, ...(before !== null && call ? { beforeCall: call } : {}) } : {}),
      unsandboxed: c.isolation === "none", again: v.variant === 1,
    };
    return {
      id: c.id, kind: "code", concept: c.title, domain: "code", topic: c.repo, misconceptions: [], correct: q.why, evidence: { quote: "", source: "" }, sources: [], createdAt: c.createdAt,
      spec: { root: "card", elements: { card: { type: "Beats", props: {}, children: ["check"] }, check: { type: "RunCheck", props: props as unknown as Record<string, unknown> } } },
    };
  });
  return { cards, closed };
}
