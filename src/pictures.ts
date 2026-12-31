import type { Prompt, State } from "./session.ts";

const PROBE_WORDS = 12;
const squash = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}$%.]+/gu, " ").trim()} `;

/** A short follow-up on the subskill just asked about ("Why that one?"): it leans on what is already on screen. */
const probe = (p: Prompt, before: Prompt | undefined) => !!p.skill && p.skill === before?.skill && p.question.trim().split(/\s+/).length <= PROBE_WORDS;

const drew = (p: Prompt) => !!p.show || p.kind === "learn";

/** Questions in a row, this one included, that set up something new and drew nothing. Quick follow-ups don't count. */
export function undrawn(asked: Prompt[], next: Prompt): number {
  const all = [...asked, next];
  if (drew(next) || probe(next, asked.at(-1))) return 0;
  const drawn = all.findLastIndex(drew);
  return all.filter((p, i) => i > drawn && !probe(p, all[i - 1])).length;
}

/** The givens a Compare only says again. The learner then reads one fact twice and learns nothing from the table. */
export function repeatedGivens(p: Prompt, givens: State["givens"]): string[] {
  if (p.show?.type !== "Compare") return [];
  const { rows, model } = p.show.props as { rows: { a: string; b: string }[]; model?: unknown };
  if (model) return []; // it flips from the belief to what happens, so it shows a change
  const cells = rows.map((r) => [squash(r.a), squash(r.b)]);
  const hits = (g: { value: string }) => cells.map((r) => r.some((c) => c.includes(squash(g.value))));
  const repeated = givens.filter((g) => hits(g).some(Boolean));
  const covered = rows.filter((_, i) => repeated.some((g) => hits(g)[i])).length;
  return repeated.length >= 2 && covered * 2 >= rows.length ? repeated.map((g) => g.label) : [];
}
