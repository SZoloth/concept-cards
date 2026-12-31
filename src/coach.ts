import type { Prompt, State } from "./session.ts";

// Ways a tutor's question gives its answer away or tests a word in place of the idea, from one live session
// (2026-12-30). The CLI refuses these before the learner sees anything (Sam: "oh yeah block"), so each one has to be
// narrow: a good prediction question must pass. --force "<reason>" is for the case it gets wrong.

const OUTCOME = /\b(?:results?|outcomes?|effects?|consequences?|later|aftermath)\b/i;
const SORTING = /^\s*(?:match|classify|categorize|sort)\b.*\b(?:to|as|into|by|on)\b|\bwhich\s+(?:archetype|category|rung|type|kind)\s+(?:is|are|does|do)\s+(?:this|that|it|these|each|they|move|moves)\b/i;
const EITHER = /\b(?:is|are|was|were)\s+(?:this|that|these|it|the)\b/i;
const PREDICTS = /\bpredict|\bwhat\s+(?:happens|breaks|changes|goes wrong)\b/i;
const FILLER = new Set("a an the to of in on at for and or is are was be it its that this with by as from so then they their them more most even".split(" "));

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}%$'’-]+/gu) ?? [];
const content = (s: string) => new Set(words(s).filter((w) => w.length > 2 && !FILLER.has(w)).map((w) => (w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, "") : w)));

type Names = string[][];
/** Whether the words next to an "or" name a term: "fixes that fail", or just "balancing" for "balancing loop". */
const names = (side: string[], terms: Names, end: "last" | "first") => {
  const s = side.filter((w) => !["a", "an", "the"].includes(w));
  return terms.some((t) => {
    const near = end === "last" ? s.slice(-t.length) : s.slice(0, t.length);
    return near.join(" ") === t.join(" ") || (t.length > 1 && (end === "last" ? s.at(-1) : s[0]) === t[0]);
  });
};
function asksForLabel(p: Prompt, terms: Names): boolean {
  if (SORTING.test(p.question)) return true;
  if (p.kind === "choice" && p.options.filter((o) => terms.some((t) => t.join(" ") === words(o).join(" "))).length >= 2) return true;
  if (!EITHER.test(p.question)) return false;
  return p.question.split(/\s+or\s+/i).slice(0, -1).some((left, i) => names(words(left), terms, "last") && names(words(p.question.split(/\s+or\s+/i)[i + 1]!), terms, "first"));
}

/** Most of a sentence's own words turn up in the held-back text. */
const tells = (said: string, held: Set<string>) => said.split(/(?<=[.!?])\s+/).some((s) => {
  const own = [...content(s)];
  return own.length >= 3 && own.filter((w) => held.has(w)).length / own.length >= 0.6;
});

export function coach(p: Prompt, st: Pick<State, "givens" | "turns" | "skills" | "terms">): string[] {
  if (p.kind === "learn") return [];
  const out: string[] = [];
  const terms = st.terms.flatMap((t) => [t.term, ...(t.aliases ?? [])]).map(words).filter((t) => t.length);
  if (asksForLabel(p, terms)) out.push("question: this asks for a label, and the term's own definition is one hover away. Give the starting state and ask what happens next and why. Name the pattern in the next lead, once they have worked it out");
  const held = content(p.reveal?.text ?? "");
  const asked = words(p.question).join(" ");
  const guess = !!p.reveal || PREDICTS.test(p.question);
  const told = st.givens.filter((g) => (guess && OUTCOME.test(g.label)) || tells(g.value, held) || (/\d/.test(g.label) && ` ${asked} `.includes(` ${words(g.label).join(" ")} `) && PREDICTS.test(p.question))).map((g) => `"${g.label}"`);
  if (told.length) out.push(`givens: ${told.join(", ")} tells what happens. Pin the givens again without it, and put it in "reveal"`);
  if (p.lead && tells(p.lead, held)) out.push('lead: it says what "reveal" holds back. Keep the lead to their last answer');
  const same = (t: State["turns"][number]) => t.prompt.skill === p.skill;
  // After a lesson or a reveal the mechanism is no secret, so its loop may be drawn.
  if (p.show?.type === "Loop" && !st.turns.some((t) => same(t) && (t.prompt.kind === "learn" || t.revealed))) out.push('picture: a Loop draws the whole mechanism before they answer. Move it to "reveal", and show only the starting state');
  const skill = st.skills.find((k) => k.id === p.skill);
  if (skill && skill.history.length && skill.level <= 1 && !st.turns.some((t) => same(t) && t.prompt.kind === "learn"))
    out.push(`level: "${skill.label}" is at ${skill.level}/5 and has had no lesson. Teach it in the pane first (kind "learn"), then ask`);
  const last = st.turns.filter((t) => t.answer).at(-1);
  if (last && same(last) && !p.show && (last.prompt.kind === "learn" || last.prompt.show?.type === "Steps"))
    out.push("timing: they saw this one turn ago, so asking without it in view tests memory, not understanding. Ask with a picture of a new case, or ask about something else first");
  return out;
}
