import { existsSync, readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { root } from "./store.ts";

// What the learner tells the system outside an answer: terms they couldn't explain before a deck, right answers
// they guessed, phrases they asked about. Append-only, like the other logs; the tutor reads it by topic.
const meta = { id: z.string().min(8), at: z.iso.datetime(), topic: z.string().min(1) }; // uncapped, like a card's topic or legacy domain: the tutor looks signals up by the exact value
const phrase = z.string().trim().min(1).max(200);
export const signal = z.discriminatedUnion("type", [
  z.object({ ...meta, type: z.literal("calibrate"), unclear: z.array(z.string().max(40)).max(24), known: z.array(z.string().max(40)).max(24) }),
  z.object({
    ...meta, type: z.literal("guessed"), cardId: z.string().max(160), question: z.string().max(200), scheduled: z.boolean().describe("true when it moved the card's schedule (a check)"),
    guess: z.string().min(8).optional().describe("the guess record it wrote, when it relabeled a review; an undo after that record takes the flag back"),
  }),
  z.object({
    ...meta, type: z.literal("explained"), cardId: z.string().max(160), question: z.string().max(200), answer: z.string().trim().min(1).max(600),
    verdict: z.enum(["right", "partly", "wrong"]).optional().describe("the local grader's verdict; absent when nothing graded it"),
    got: z.string().max(300).optional(), missed: z.string().max(300).optional(),
  }),
  z.object({ ...meta, type: z.literal("ask"), cardId: z.string().max(160).optional(), phrase, intent: z.enum(["simple", "example", "why", "tutor"]), context: z.string().max(600).optional() }),
]);
export type Signal = z.infer<typeof signal>;
type Draft = { [K in Signal["type"]]: Omit<Extract<Signal, { type: K }>, "id" | "at"> }[Signal["type"]];

const path = () => join(root(), "signals.jsonl");

export function loadSignals(): Signal[] {
  if (!existsSync(path())) return [];
  return readFileSync(path(), "utf8").split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const r = signal.safeParse(JSON.parse(line));
      return r.success ? [r.data] : [];
    } catch {
      return []; // a torn line from a crash mid-append
    }
  });
}

export function appendSignal(draft: Draft, now = new Date()): Signal {
  const s = signal.parse({ ...draft, id: crypto.randomUUID(), at: now.toISOString() }); // the server owns id and clock
  mkdirSync(root(), { recursive: true });
  const torn = existsSync(path()) && readFileSync(path(), "utf8").length > 0 && !readFileSync(path(), "utf8").endsWith("\n");
  appendFileSync(path(), (torn ? "\n" : "") + JSON.stringify(s) + "\n");
  return s;
}

/** Signals the learner still stands by: a guess whose record he took back (Undo) is gone. */
export function standing(signals: Signal[], withdrawn: Set<string>): Signal[] {
  return signals.filter((s) => !(s.type === "guessed" && s.guess && withdrawn.has(s.guess)));
}

/** Calibration by topic: every term already shown, and the ones the learner couldn't explain (latest answer wins). */
export function calibration(signals: Signal[]): Record<string, { seen: string[]; unclear: string[] }> {
  // A Map, not an object: a topic may be called "constructor".
  const out = new Map<string, { seen: Set<string>; unclear: Set<string> }>();
  for (const s of signals) {
    if (s.type !== "calibrate") continue;
    if (!out.has(s.topic)) out.set(s.topic, { seen: new Set(), unclear: new Set() });
    const c = out.get(s.topic)!;
    for (const t of s.known) { c.seen.add(t.toLowerCase()); c.unclear.delete(t.toLowerCase()); }
    for (const t of s.unclear) { c.seen.add(t.toLowerCase()); c.unclear.add(t.toLowerCase()); }
  }
  return Object.fromEntries([...out].map(([k, v]) => [k, { seen: [...v.seen], unclear: [...v.unclear] }]));
}

/** One line per signal, for the tutor. */
export function describe(s: Signal): string {
  if (s.type === "calibrate") return s.unclear.length ? `couldn't explain before the deck: ${s.unclear.join(", ")}` : `said they know: ${s.known.join(", ")}`;
  if (s.type === "guessed") return `got "${s.question}" right but says it was a guess (${s.cardId})`;
  if (s.type === "explained") {
    const graded = s.verdict ? ` (local grader: ${s.verdict}${s.missed ? `; missed: ${s.missed}` : ""})` : " (not graded here; judge it yourself)";
    return `explained "${s.question}" in their own words: "${s.answer}"${graded} (${s.cardId})`;
  }
  const what = { simple: "asked what this means", example: "asked for an example of", why: "asked why this matters:", tutor: "asks you about" }[s.intent];
  return `${what} "${s.phrase}"${s.cardId ? ` (${s.cardId})` : ""}`;
}
