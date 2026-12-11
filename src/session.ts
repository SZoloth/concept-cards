import { mkdirSync, readFileSync, appendFileSync, existsSync, readdirSync, statSync, openSync, closeSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { root } from "./store.ts";
import { beatErrors } from "./card.ts";

// A tutoring session is an append-only log, like reviews.jsonl: the skill map, the open question and
// every answer are rebuilt by replaying it, so any agent (or a new conversation) can pick up from the file.
// The tutor writes through `cards tutor`; the app writes only answers and disputes.

export const LEVELS = ["unaware", "heard of it", "can follow along", "can do with help", "can do independently", "can teach it"] as const;

/** Pictures a turn may show: drawings only. Screens that grade or reveal an answer stay in cards. */
export const SHOWABLE = ["Split", "Flow", "Plot", "Delta", "Scene", "Loop", "Dots", "Trace", "Code", "Steps", "Scrubber"] as const;

const skillId = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "kebab-case").max(40);
const skill = z.object({ id: skillId, label: z.string().min(1).max(60), branch: z.string().max(40).optional() });
const given = z.object({ label: z.string().min(1).max(32), value: z.string().min(1).max(48) });
const show = z.object({ type: z.enum(SHOWABLE), props: z.record(z.string(), z.unknown()) });

const base = { question: z.string().min(1).max(600), lead: z.string().max(900).optional(), show: show.optional(), skill: skillId.optional() };
export const prompt = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), ...base }),
  z.object({ kind: z.literal("choice"), ...base, options: z.array(z.string().min(1).max(160)).min(2).max(5), explain: z.boolean().optional().describe("also ask why, in a text box") }),
  z.object({ kind: z.literal("number"), ...base, min: z.number(), max: z.number(), step: z.number().positive().optional(), unit: z.string().max(16).optional() }),
]);
export type Prompt = z.infer<typeof prompt>;

export const answer = z.object({
  text: z.string().max(8000).optional(),
  option: z.number().int().min(0).optional(),
  value: z.number().optional(),
});
export type AnswerBody = z.infer<typeof answer>;

const meta = { id: z.string().min(8), at: z.iso.datetime() };
export const event = z.discriminatedUnion("type", [
  z.object({ ...meta, type: z.literal("start"), topic: z.string().min(1).max(80), target: z.number().int().min(1).max(5), skills: z.array(skill).min(1).max(12) }),
  z.object({ ...meta, type: z.literal("level"), skill: skillId, level: z.number({ message: "level is a whole number from 0 to 5" }).int("level is a whole number from 0 to 5").min(0, "level is a whole number from 0 to 5").max(5, "level is a whole number from 0 to 5"), evidence: z.string().min(1).max(300) }),
  z.object({ ...meta, type: z.literal("focus"), skill: skillId }),
  z.object({ ...meta, type: z.literal("givens"), items: z.array(given).max(8) }),
  z.object({ ...meta, type: z.literal("ask"), turn: z.string().min(8), prompt }),
  z.object({ ...meta, type: z.literal("answer"), turn: z.string().min(8), answer, via: z.enum(["pane", "terminal"]) }),
  z.object({ ...meta, type: z.literal("dispute"), skill: skillId, level: z.number().int().min(0, "level is 0-5").max(5, "level is 0-5"), reason: z.string().min(1).max(600) }),
  z.object({ ...meta, type: z.literal("card"), cardId: z.string().max(48) }),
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
  const r = event.safeParse({ id: randomUUID(), at: now.toISOString(), ...draft });
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const e = r.data;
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
  if (e.type === "ask") {
    if (st.open) return `turn ${st.open.turn} is still waiting for an answer; wait for it or record one with cards tutor answer`;
    if (e.prompt.skill && !known(e.prompt.skill)) return `no subskill "${e.prompt.skill}"`;
    if (e.prompt.kind === "number" && !(e.prompt.min < e.prompt.max)) return "number: min must be below max";
    if (e.prompt.kind === "number" && e.prompt.step !== undefined && e.prompt.step > e.prompt.max - e.prompt.min) return "number: step must leave at least two values to pick between";
    if (e.prompt.show) {
      const errs = beatErrors(e.prompt.show.type, e.prompt.show.props);
      if (errs.length) return `show: ${errs.join("; ")}`;
      if (e.prompt.show.type === "Split" && (e.prompt.show.props as { ask?: unknown }).ask) return "show: a Split in a turn can't carry ask; ask the question in the turn instead";
    }
  }
  if (e.type === "answer") {
    const t = st.turns.find((x) => x.turn === e.turn);
    if (!t) return `no turn "${e.turn}"`;
    if (t.answer) return "that turn is already answered";
    const a = e.answer, p = t.prompt;
    const text = a.text?.trim();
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

export type Turn = { turn: string; at: string; prompt: Prompt; answer?: AnswerBody; answeredAt?: string; via?: "pane" | "terminal" };
export type SkillState = { id: string; label: string; branch?: string; level: number; history: { level: number; evidence: string; at: string }[]; dispute?: { level: number; reason: string; at: string } };
export type State = {
  topic: string | null; target: number; skills: SkillState[]; focus: string | null;
  givens: { label: string; value: string }[]; turns: Turn[]; open: Turn | null; cards: string[]; updated: string | null; skipped: number;
};

export function state(events: SessionEvent[] & { skipped?: number }): State {
  const st: State = { topic: null, target: 4, skills: [], focus: null, givens: [], turns: [], open: null, cards: [], updated: null, skipped: events.skipped ?? 0 };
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
    if (e.type === "ask") st.turns.push({ turn: e.turn, at: e.at, prompt: e.prompt });
    if (e.type === "answer") {
      const t = st.turns.find((x) => x.turn === e.turn);
      if (t && !t.answer) Object.assign(t, { answer: e.answer, answeredAt: e.at, via: e.via });
    }
    if (e.type === "card" && !st.cards.includes(e.cardId)) st.cards.push(e.cardId);
  }
  const last = st.turns.at(-1);
  st.open = last && !last.answer ? last : null;
  return st;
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

export function listSessions(): { slug: string; topic: string; updated: string; overall: number; open: boolean }[] {
  if (!existsSync(dir())) return [];
  return readdirSync(dir()).filter((f) => f.endsWith(".jsonl")).flatMap((f) => {
    const s = f.slice(0, -6);
    const st = state(loadEvents(s));
    return st.topic ? [{ slug: s, topic: st.topic, updated: st.updated!, overall: overall(st), open: !!st.open }] : [];
  }).sort((a, b) => b.updated.localeCompare(a.updated));
}

/** Resolve when the turn has an answer, or null after `ms`. Polls the file: the waiting CLI needs no server. */
export async function waitFor(s: string, turn: string, ms: number, every = 250): Promise<Turn | null> {
  const end = Date.now() + ms;
  let seen = "";
  for (;;) {
    const st = statSync(pathOf(s), { throwIfNoEntry: false });
    const stamp = `${st?.size}:${st?.mtimeMs}`;
    if (stamp !== seen) { // replay only when the file changed; a long wait stays a stat call every tick
      seen = stamp;
      const t = state(loadEvents(s)).turns.find((x) => x.turn === turn);
      if (!t) throw new Error(`no turn "${turn}"`);
      if (t.answer) return t;
    }
    if (Date.now() >= end) return null;
    await new Promise((r) => setTimeout(r, Math.min(every, Math.max(0, end - Date.now()))));
  }
}
