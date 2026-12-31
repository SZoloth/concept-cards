import { mkdirSync, readFileSync, appendFileSync, existsSync, readdirSync, statSync, openSync, closeSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { root } from "./store.ts";
import { beatErrors, sayIssue } from "./card.ts";
import { loadMethods, methodId, unknownMethod, type Method } from "./methods.ts";
import { deeper } from "./deeper.ts";
import { explored, step } from "./lesson.ts";
import { terms as termList, mergeTerms, type Term } from "./terms.ts";

// A tutoring session is an append-only log, like reviews.jsonl: the skill map, the open question and
// every answer are rebuilt by replaying it, so any agent (or a new conversation) can pick up from the file.
// The tutor writes through `cards tutor`; the app writes only answers and disputes.

export const LEVELS = ["unaware", "heard of it", "can follow along", "can do with help", "can do independently", "can teach it"] as const;

/** Pictures a turn may show: drawings only. Screens that grade or reveal an answer stay in cards. */
export const SHOWABLE = ["Split", "Flow", "Plot", "Delta", "Scene", "Loop", "Dots", "Trace", "Code", "Steps", "Scrubber", "Compare", "Interactive"] as const;

const skillId = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "kebab-case").max(40);
const skill = z.object({ id: skillId, label: z.string().min(1).max(60), branch: z.string().max(40).optional() });
const given = z.object({ label: z.string().min(1).max(32), value: z.string().min(1).max(72) });
const show = z.object({ type: z.enum(SHOWABLE), props: z.record(z.string(), z.unknown()) });

const base = { question: z.string().min(1).max(600), lead: z.string().max(900).optional(), show: show.optional(), skill: skillId.optional(), method: methodId.optional().describe("id of a library method (cards methods) shown with the question: how to work it out, never the answer"),
  deeper: deeper.optional().describe("the long version of the feedback in lead, closed until the learner opens it"),
  reveal: z.object({ show: show.optional(), text: z.string().trim().min(1).max(700).optional() }).refine((r) => r.show || r.text, "needs show, text or both").optional().describe("what happens, held back until the tutor releases it with cards tutor reveal, once the learner has worked it out or run out of tries. The pane then puts it where the question's picture was") };
const side = z.array(z.string().trim().min(1).max(18)).min(2).max(3);
export const prompt = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), ...base }),
  z.object({ kind: z.literal("choice"), ...base, options: z.array(z.string().min(1).max(160)).min(2).max(5), explain: z.boolean().optional().describe("also ask why, in a text box") }),
  z.object({ kind: z.literal("number"), ...base, min: z.number(), max: z.number(), step: z.number().positive().optional(), unit: z.string().max(16).optional() }),
  z.object({ kind: z.literal("learn"), ...base, question: z.string().min(1).max(120).describe("the lesson's title"), beats: z.array(step.extend({ show: show.optional().describe("this step's own picture; without one, the turn's show stays up") })).min(2).max(5) }),
  z.object({
    kind: z.literal("matrix-pick"), ...base, rows: side, cols: side,
    cells: z.array(z.array(z.tuple([z.string().min(1).max(6), z.string().min(1).max(6)]))).describe("cells[row][col] = [what the row player gets, what the column player gets], 6 characters at most: 3, -$1.2K"),
    players: z.object({ row: z.string().trim().min(1).max(16), col: z.string().trim().min(1).max(16) }).optional().describe("who picks the row and who picks the column"),
    explain: z.literal(true, { message: "must be true: a cell alone doesn't show the learner's reasoning" }),
  }),
]);
export type Prompt = z.infer<typeof prompt>;

export const answer = z.object({
  text: z.string().max(8000).optional(),
  option: z.number().int().min(0).optional(),
  value: z.number().optional(),
  cell: z.tuple([z.number().int().min(0), z.number().int().min(0)]).optional().describe("[row, column] of a matrix-pick, from 0"),
  seen: z.number().int().min(1).optional().describe("steps of a lesson the learner opened"),
  told: z.literal(true).optional().describe("the learner pressed Just tell me: the question is closed, and nothing they typed was sent"),
  explored: explored.optional().describe("what the learner did in the turn's drawing"),
});
export type AnswerBody = z.infer<typeof answer>;

const forced = z.string().trim().min(8).max(300).optional().describe("why the tutor overrode a check");
const meta = { id: z.string().min(8), at: z.iso.datetime() };
export const event = z.discriminatedUnion("type", [
  z.object({ ...meta, type: z.literal("start"), topic: z.string().min(1).max(80), target: z.number().int().min(1).max(5), skills: z.array(skill).min(1).max(12) }),
  z.object({ ...meta, type: z.literal("level"), skill: skillId, level: z.number({ message: "level is a whole number from 0 to 5" }).int("level is a whole number from 0 to 5").min(0, "level is a whole number from 0 to 5").max(5, "level is a whole number from 0 to 5"), evidence: z.string().min(1).max(300), forced }),
  z.object({ ...meta, type: z.literal("focus"), skill: skillId }),
  z.object({ ...meta, type: z.literal("givens"), items: z.array(given).max(8) }),
  z.object({ ...meta, type: z.literal("ask"), turn: z.string().min(8), prompt, forced }),
  z.object({ ...meta, type: z.literal("amend"), turn: z.string().min(8), prompt, forced }),
  z.object({ ...meta, type: z.literal("reveal"), turn: z.string().min(8) }),
  z.object({ ...meta, type: z.literal("flag"), turn: z.string().min(8), rev: z.number().int().min(0).describe("the wording they flagged") }),
  z.object({ ...meta, type: z.literal("withdraw"), turn: z.string().min(8) }),
  z.object({ ...meta, type: z.literal("answer"), turn: z.string().min(8), answer, via: z.enum(["pane", "terminal"]), rev: z.number().int().min(0).optional().describe("how often the question had been amended when the learner answered it") }),
  z.object({ ...meta, type: z.literal("dispute"), skill: skillId, level: z.number().int().min(0, "level is 0-5").max(5, "level is 0-5"), reason: z.string().min(1).max(600) }),
  z.object({ ...meta, type: z.literal("card"), cardId: z.string().max(48) }),
  z.object({ ...meta, type: z.literal("terms"), items: termList }),
  z.object({ ...meta, type: z.literal("note"), turn: z.string().min(8), text: z.string().trim().min(1).max(600) }),
  z.object({ ...meta, type: z.literal("heard"), signals: z.array(z.string().min(8)).min(1).max(50).describe("ids of Ask-tutor signals a wait already delivered, so the next wait doesn't wake on them") }),
]);
export type SessionEvent = z.infer<typeof event>;
type Draft = { [K in SessionEvent["type"]]: Omit<Extract<SessionEvent, { type: K }>, "id" | "at"> }[SessionEvent["type"]];

export const slug = (topic: string) => topic.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "session";
const dir = () => join(root(), "sessions");
const pathOf = (s: string) => join(dir(), `${s}.jsonl`);

/** Events in order. Lines that don't parse (a torn write, or an event from a newer version) are counted in `skipped`, never silently lost. */
export function loadEvents(s: string): SessionEvent[] & { skipped?: number } {
  if (!/^[a-z0-9-]+$/.test(s) || !existsSync(pathOf(s))) return [];
  const out: SessionEvent[] & { skipped?: number } = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const line of readFileSync(pathOf(s), "utf8").split("\n")) {
    if (!line.trim()) continue;
    let raw: unknown;
    try { raw = JSON.parse(line); } catch { skipped++; continue; }
    const r = event.safeParse(raw);
    if (!r.success) skipped++;
    else if (!seen.has(r.data.id)) { seen.add(r.data.id); out.push(r.data); }
  }
  if (skipped) out.skipped = skipped;
  return out;
}

/** Validate against the session as it stands, then append. Throws a readable error instead of writing a bad event. */
/** Validate against the session as it stands, then append. Throws a readable error instead of writing a bad event.
 *  `topic`, when given, must be the topic that owns this log: different topics can share a slug ("C" and "C++"). */
export function append(s: string, draft: Draft, { now = new Date(), topic }: { now?: Date; topic?: string } = {}): SessionEvent {
  const e = parse(draft, now);
  mkdirSync(dir(), { recursive: true });
  return withLock(s, () => {
    const st = state(loadEvents(s));
    if (topic && st.topic && st.topic !== topic) throw new Error(owned(s, st.topic));
    const problem = check(st, e);
    if (problem) throw new Error(problem);
    const p = pathOf(s);
    const torn = existsSync(p) && statSync(p).size > 0 && !readFileSync(p, "utf8").endsWith("\n");
    appendFileSync(p, (torn ? "\n" : "") + JSON.stringify(e) + "\n");
    return e;
  });
}

function parse(draft: Draft, now: Date): SessionEvent {
  const r = event.safeParse({ id: randomUUID(), at: now.toISOString(), ...draft });
  if (!r.success) throw new Error(r.error.issues.map((i) => sayIssue(i, draft)).join("; "));
  return r.data;
}

/** The event append would write, or the error it would throw, with nothing written: for checks that come before the learner sees it. */
export function vet(st: State, draft: Draft): SessionEvent {
  const e = parse(draft, new Date());
  const problem = check(st, e);
  if (problem) throw new Error(problem);
  return e;
}

export const owned = (s: string, topic: string) => `the session file "${s}" belongs to the topic "${topic}"; give this topic a more distinct name`;

// The CLI and the server both append; check-then-write must not interleave between them.
// shortcut: a sync spin (15 ms sleeps, 3 s cap) stalls the server's event loop while the CLI holds the lock.
// Locks are held for one append (well under 10 ms), so for one learner and one tutor that never shows.
function withLock<T>(s: string, fn: () => T): T {
  const lock = `${pathOf(s)}.lock`;
  const until = Date.now() + 3000;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 10_000) { try { unlinkSync(lock); } catch {} continue; } // left by a crashed writer
      if (Date.now() > until) throw new Error(`session "${s}" is locked by another writer; try again`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
  }
  try { return fn(); } finally { try { unlinkSync(lock); } catch {} }
}

function check(st: State, e: SessionEvent): string | null {
  if (e.type === "start") return st.topic && st.topic !== e.topic ? `this log belongs to "${st.topic}"` : null;
  if (!st.topic) return "no session yet: run cards tutor start first";
  const known = (id: string) => st.skills.some((k) => k.id === id);
  if ((e.type === "level" || e.type === "focus" || e.type === "dispute") && !known(e.skill)) return `no subskill "${e.skill}"; known: ${st.skills.map((k) => k.id).join(", ")}`;
  // The skill's own rule: a level is earned on two checks. The first level is the diagnostic's; after it, a raise needs
  // two answers the learner gave in the pane, so a complaint or an answer someone typed for them can't move it.
  if (e.type === "level" && !e.forced) {
    const k = st.skills.find((x) => x.id === e.skill)!;
    const since = k.history.at(-1)?.at;
    const checks = st.turns.filter((t) => t.prompt.skill === k.id && t.prompt.kind !== "learn" && t.via === "pane" && !t.answer?.told && !flagged(t) && t.answeredAt! > (since ?? "")).length;
    if (since && e.level > k.level && checks < 2) return `level: raising ${k.id} above ${k.level} takes two answers in the pane since it was last set, and there ${checks === 1 ? "is one" : "are none"}. Told and flagged questions don't count. Ask again with "skill": "${k.id}", or pass --force "<reason>" when they showed it somewhere else`;
  }
  if (e.type === "reveal") {
    const t = st.turns.find((x) => x.turn === e.turn);
    if (!t) return gone(st, e.turn);
    if (!t.prompt.reveal) return "that turn has nothing to reveal";
    if (!t.answer) return "they haven't answered yet; a reveal now would give it away";
    if (t.revealed) return "that turn is already revealed";
  }
  if (e.type === "ask" && st.open) return `turn ${st.open.turn} is still waiting for an answer; wait for it, change it with cards tutor amend, take it back with cards tutor withdraw, or record an answer with cards tutor answer`;
  if (e.type === "amend") {
    const t = st.turns.find((x) => x.turn === e.turn);
    if (!t) return gone(st, e.turn);
    if (t.answer) return "that turn is already answered, so its question can't change; withdraw it, or ask again";
  }
  if (e.type === "withdraw" && !st.turns.some((x) => x.turn === e.turn)) return gone(st, e.turn);
  if (e.type === "ask" || e.type === "amend") {
    if (e.prompt.skill && !known(e.prompt.skill)) return `no subskill "${e.prompt.skill}"`;
    const missing = e.prompt.method && unknownMethod(e.prompt.method, loadMethods());
    if (missing) return `method: ${missing}`;
    if (e.prompt.kind === "number" && !(e.prompt.min < e.prompt.max)) return "number: min must be below max";
    if (e.prompt.kind === "number" && e.prompt.step !== undefined && e.prompt.step > e.prompt.max - e.prompt.min) return "number: step must leave at least two values to pick between";
    if (e.prompt.kind === "matrix-pick") {
      const { rows, cols, cells } = e.prompt;
      if (cells.length !== rows.length || cells.some((r) => r.length !== cols.length)) return `cells: needs ${rows.length} rows of ${cols.length} payoff pairs, one per entry in rows and cols`;
      if ([rows, cols].some((side) => new Set(side.map((x) => x.toLowerCase())).size !== side.length)) return "rows and cols: each move may appear once";
    }
    if (e.prompt.deeper && !e.prompt.lead?.trim()) return "deeper: it explains the feedback in lead; add a lead";
    const p = e.prompt;
    if (p.kind === "learn") {
      if (p.reveal) return "reveal: a lesson hides nothing; put it in the last step";
      if (!p.show && !p.beats.some((b) => b.show)) return "a lesson needs a drawing: add show, or a show on its steps";
      const own = p.beats.findIndex((b) => b.show?.type === "Interactive");
      if (own >= 0) return `beats.${own}.show: put an Interactive in the lesson's show, and move it on in cards.onStep`;
    }
    const pictures = [["show", p.show], ["reveal.show", p.reveal?.show], ...(p.kind === "learn" ? p.beats.map((b, i) => [`beats.${i}.show`, b.show] as const) : [])] as const;
    for (const [at, x] of pictures) {
      if (!x) continue;
      const errs = beatErrors(x.type, x.props);
      if (errs.length) return `${at}: ${errs.join("; ")}`;
      if (x.type === "Split" && x.props.ask) return `${at}: a Split in a turn can't carry ask; ask the question in the turn instead`;
      if (x.type === "Interactive" && x.props.steps && at === "show") return p.kind === "learn" ? "show: put the steps in the lesson's beats" : 'show: steps explain the drawing before the learner answers; ask without them, or make this turn a "learn"';
    }
  }
  if (e.type === "note") {
    const on = noted(st);
    if (!on) return "no question is open; put feedback in the next ask's lead";
    if (e.turn !== on.turn) return st.open ? `notes go on the open question (${on.turn})` : `notes go on the question they asked to be told about (${on.turn})`;
  }
  if (e.type === "flag") {
    if (e.turn !== st.open?.turn) return st.turns.some((t) => t.turn === e.turn) ? "that turn is already answered" : gone(st, e.turn);
    if (e.rev !== (st.open.rev ?? 0)) return "the tutor just changed this question; read it again";
    if (flagged(st.open)) return "that question is already flagged";
  }
  if (e.type === "answer") {
    const t = st.turns.find((x) => x.turn === e.turn);
    if (!t) return gone(st, e.turn);
    if (t.answer) return "that turn is already answered";
    // An answer written for the old wording could pick an option that now says something else.
    if (e.rev !== undefined && e.rev !== (t.rev ?? 0)) return "the tutor just changed this question; read it again, then send";
    const a = e.answer, p = t.prompt;
    const text = a.text?.trim();
    if (a.told) return p.kind === "learn" ? "a lesson already tells" : text || a.option !== undefined || a.value !== undefined || a.cell || a.seen ? "told closes the question without an answer; send it alone" : null;
    if (a.seen !== undefined && p.kind !== "learn") return `a ${p.kind} question takes no seen`;
    if (p.kind === "learn") return a.seen !== p.beats.length || text || a.option !== undefined || a.value !== undefined || a.cell ? `a lesson is done once all ${p.beats.length} steps are seen` : null;
    if (a.cell && p.kind !== "matrix-pick") return `a ${p.kind} question takes no cell`;
    if (p.kind === "matrix-pick") {
      if (!a.cell || a.option !== undefined || a.value !== undefined) return "this question needs a cell";
      if (a.cell[0] >= p.rows.length || a.cell[1] >= p.cols.length) return "cell out of range";
      if (!text) return "this question also asks why; include text";
    }
    if (p.kind === "text") return !text ? "a text question needs a text answer" : a.option !== undefined || a.value !== undefined ? "a text question takes only text" : null;
    if (p.kind === "choice") {
      if (a.option === undefined || a.value !== undefined) return "a choice question needs an option (and optionally text saying why)";
      if (a.option >= p.options.length) return "option out of range";
      if (p.explain && !text) return "this question also asks why; include text";
    }
    if (p.kind === "number") {
      if (a.value === undefined || a.option !== undefined) return "a number question needs a value";
      if (a.value < p.min || a.value > p.max) return "value out of range";
    }
  }
  return null;
}

/** Whether the learner flagged the wording that is up now; amending it answers the flag. */
export const flagged = (t: Turn) => t.flag !== undefined && t.flag.rev === (t.rev ?? 0);
/** The turn a note goes under: the open question, or the one just closed by Just tell me, which waits for the telling. */
export const noted = (st: Pick<State, "open" | "turns">) => st.open ?? (st.turns.at(-1)?.answer?.told ? st.turns.at(-1)! : null);

const gone = (st: State, turn: string) => (st.withdrawn.includes(turn) ? `turn ${turn} was withdrawn` : `no turn "${turn}"`);

export type Turn = { turn: string; at: string; prompt: Prompt;
  /** How often the tutor amended the question while it was open; absent when never. */
  rev?: number;
  /** The tutor released what the turn held back. */
  revealed?: boolean;
  /** The learner said something is wrong with the question; id is the event, for waking the tutor once. */
  flag?: { id: string; rev: number }; answer?: AnswerBody; answeredAt?: string; via?: "pane" | "terminal"; notes?: { at: string; text: string }[];
  /** The library method prompt.method names, filled in by withMethods; absent when the library no longer has it. */
  method?: Method };
export type SkillState = { id: string; label: string; branch?: string; level: number; history: { level: number; evidence: string; at: string }[]; dispute?: { level: number; reason: string; at: string } };
export type State = {
  topic: string | null; target: number; skills: SkillState[]; focus: string | null;
  givens: { label: string; value: string }[]; turns: Turn[]; open: Turn | null; cards: string[]; updated: string | null; skipped: number;
  terms: Term[]; heard: string[];
  /** Turns the tutor took back. They are in the log and nowhere else in the state. */
  withdrawn: string[];
  /** The newest question's id, even once withdrawn. */
  latest: string | null;
  /** The last reveal, and the turn that was on screen when the tutor released it: often a probe, not the turn that held it. */
  released: { turn: string; during: string } | null;
};
export const promptFields = new Set(prompt.options.flatMap((o) => Object.keys(o.shape)));

export function state(events: SessionEvent[] & { skipped?: number }): State {
  const st: State = { topic: null, target: 4, skills: [], focus: null, givens: [], turns: [], open: null, cards: [], updated: null, skipped: events.skipped ?? 0, terms: [], heard: [], withdrawn: [], latest: null, released: null };
  for (const e of events) {
    st.updated = e.at;
    if (e.type === "start") {
      // A restart may restructure the map; levels carry over for subskills that keep their id.
      const prev = new Map(st.skills.map((k) => [k.id, k]));
      st.topic = e.topic;
      st.target = e.target;
      st.skills = e.skills.map((k) => ({ ...k, level: prev.get(k.id)?.level ?? 0, history: prev.get(k.id)?.history ?? [], dispute: prev.get(k.id)?.dispute }));
    }
    const sk = "skill" in e ? st.skills.find((k) => k.id === e.skill) : undefined;
    if (e.type === "level" && sk) {
      sk.level = e.level;
      sk.history.push({ level: e.level, evidence: e.evidence, at: e.at });
      sk.dispute = undefined; // a tutor's new verdict answers any open dispute on that subskill
    }
    if (e.type === "focus" && sk) st.focus = sk.id;
    if (e.type === "dispute" && sk) sk.dispute = { level: e.level, reason: e.reason, at: e.at };
    if (e.type === "givens") st.givens = e.items;
    if (e.type === "ask") {
      st.latest = e.turn;
      st.turns.push({ turn: e.turn, at: e.at, prompt: e.prompt });
    }
    if (e.type === "amend") {
      const t = st.turns.find((x) => x.turn === e.turn);
      if (t && !t.answer) Object.assign(t, { prompt: e.prompt, rev: (t.rev ?? 0) + 1 });
    }
    if (e.type === "flag") {
      const t = st.turns.find((x) => x.turn === e.turn);
      if (t) t.flag = { id: e.id, rev: e.rev };
    }
    if (e.type === "reveal") {
      const t = st.turns.find((x) => x.turn === e.turn);
      if (t?.answer) {
        t.revealed = true;
        st.released = { turn: t.turn, during: st.turns.at(-1)!.turn };
      }
    }
    if (e.type === "withdraw") {
      st.turns = st.turns.filter((x) => x.turn !== e.turn);
      st.withdrawn.push(e.turn);
      // A reveal moves with what is on screen: withdrawing the probe it was released on leaves the turn before it.
      const on = st.turns.at(-1)?.turn;
      if (st.released?.turn === e.turn || !on) st.released = null;
      else if (st.released?.during === e.turn) st.released = { ...st.released, during: on };
    }
    if (e.type === "answer") {
      const t = st.turns.find((x) => x.turn === e.turn);
      if (t && !t.answer) Object.assign(t, { answer: e.answer, answeredAt: e.at, via: e.via });
    }
    if (e.type === "card" && !st.cards.includes(e.cardId)) st.cards.push(e.cardId);
    if (e.type === "terms") st.terms = mergeTerms(e.items, st.terms); // a term pinned again takes its new wording
    if (e.type === "note") {
      const t = st.turns.find((x) => x.turn === e.turn);
      if (t) t.notes = [...(t.notes ?? []), { at: e.at, text: e.text }];
    }
    if (e.type === "heard") st.heard.push(...e.signals.filter((id) => !st.heard.includes(id)));
  }
  const last = st.turns.at(-1);
  st.open = last && !last.answer ? last : null;
  return st;
}

/** The session as the pane reads it: each turn that names a method carries it, and a reveal stays out of the page until
 *  the tutor releases it. An answer alone doesn't: after a wrong one the learner still gets to find it. */
export function forPane(st: State): State {
  const hide = (t: Turn): Turn => {
    if (!t.prompt.reveal || t.revealed) return t;
    const { reveal: _, ...prompt } = t.prompt;
    return { ...t, prompt } as Turn;
  };
  const full = withMethods(st);
  return { ...full, turns: full.turns.map(hide), open: full.open && hide(full.open) };
}

function withMethods(st: State): State {
  if (!st.turns.some((t) => t.prompt.method)) return st;
  const byId = new Map(loadMethods().methods.map((m) => [m.id, m]));
  const fill = (t: Turn): Turn => { const m = t.prompt.method && byId.get(t.prompt.method); return m ? { ...t, method: m } : t; };
  return { ...st, turns: st.turns.map(fill), open: st.open && fill(st.open) };
}

export const overall = (st: State) => (st.skills.length ? st.skills.reduce((a, k) => a + k.level, 0) / (st.skills.length * 5) : 0);

/** The ASCII skill map the socratic-tutor skill asks for, built from the log instead of the tutor's memory. */
export function renderMap(st: State): string {
  const bar = (n: number, of: number) => "█".repeat(Math.round((n / of) * 10)).padEnd(10, "░");
  const w = Math.max(20, ...st.skills.map((k) => k.label.length + (k.branch ? 2 : 0)));
  const head = `Topic: ${st.topic}`.padEnd(w + 2) + `   overall: ${bar(overall(st), 1)} ${Math.round(overall(st) * 100)}%`;
  const rule = "-".repeat(head.length);
  const rows: string[] = [];
  let branch: string | undefined;
  for (const k of st.skills) {
    if (k.branch && k.branch !== branch) rows.push(`[${(branch = k.branch)}]`);
    const tag = k.id === st.focus ? "  <- current focus" : k.level >= st.target ? "  * at target" : "";
    const dispute = k.dispute ? `  (learner says ${k.dispute.level}/5)` : "";
    rows.push(`${(k.branch ? "  " : "") + k.label}`.padEnd(w + 2) + ` [${bar(k.level, 5)}]  ${k.level}/5${tag}${dispute}`);
  }
  return [head, rule, ...rows, rule, `Target: ${st.target}/5 on every subskill`].join("\n");
}

export function listSessions(): { slug: string; topic: string; updated: string; overall: number; open: boolean; terms: Term[] }[] {
  if (!existsSync(dir())) return [];
  return readdirSync(dir()).filter((f) => f.endsWith(".jsonl")).flatMap((f) => {
    const s = f.slice(0, -6);
    const st = state(loadEvents(s));
    return st.topic ? [{ slug: s, topic: st.topic, updated: st.updated!, overall: overall(st), open: !!st.open, terms: st.terms }] : [];
  }).sort((a, b) => b.updated.localeCompare(a.updated));
}

/** Resolve when the turn has an answer, or null after `ms`. Polls the file: the waiting CLI needs no server.
 *  `interrupt`, checked every tick, ends the wait early with whatever it returns (the learner asked the tutor something). */
export function waitFor(s: string, turn: string, ms: number, every?: number): Promise<Turn | null>;
export function waitFor<T>(s: string, turn: string, ms: number, every: number, interrupt: () => T | null): Promise<Turn | { interrupted: T } | null>;
export async function waitFor<T>(s: string, turn: string, ms: number, every = 250, interrupt?: () => T | null): Promise<Turn | { interrupted: T } | null> {
  const end = Date.now() + ms;
  let seen = "";
  for (;;) {
    const st = statSync(pathOf(s), { throwIfNoEntry: false });
    const stamp = `${st?.size}:${st?.mtimeMs}`;
    if (stamp !== seen) { // replay only when the file changed; a long wait stays a stat call every tick
      seen = stamp;
      const now = state(loadEvents(s));
      const t = now.turns.find((x) => x.turn === turn);
      if (!t) throw new Error(gone(now, turn));
      if (t.answer) return t;
    }
    const hit = interrupt?.();
    if (hit) return { interrupted: hit };
    if (Date.now() >= end) return null;
    await new Promise((r) => setTimeout(r, Math.min(every, Math.max(0, end - Date.now()))));
  }
}
