import { createContext, useContext, useEffect, useRef } from "react";
import type { Card } from "../src/card.ts";
import type { Explored } from "../src/lesson.ts";

export type Mode = "learn" | "review";
export type GuessOutcome = "scheduled" | "noted" | "failed";
export type Answer = { id: string; optionIndex: number; correct: boolean; misconception: string | null };
export type Act = { label: string; run: () => void };
/** What the pill offers: the beat's act, or a hint in place of one, or neither once the beat is done. other: a second button beside
 *  it. even: the two are equal choices, so Enter picks neither. */
export type Action = ((Act | { hint: string } | { done: true }) & { other?: Act; note?: string; even?: boolean }) | null;
export type BeatCtx = {
  card: Card; mode: Mode; ready: (done: boolean) => void; action: (a: Action) => void; onAnswer: (a: Answer) => void; active: boolean;
  /** The learner says a right answer was a guess (or takes that back). "scheduled": it moved the card's schedule; "noted": it didn't. */
  guessed?: (a: Answer, question: string, undo?: boolean) => Promise<GuessOutcome>;
  /** A tutor turn keeps what the learner tried in its drawing; a card has nobody to tell. */
  explore?: (control: string, value: string) => void;
  exploreState?: (state: NonNullable<Explored["state"]>) => void;
  /** The step of the lesson around this drawing, for an Interactive to follow. */
  step?: number;
  /** A code check's result, which can come seconds after the answer and change when the learner disagrees. */
  onMark?: (right: boolean) => void;
};

export const BeatContext = createContext<BeatCtx | null>(null);
/** Whether a local model is set up to check the learner's words; from the live snapshot, so it follows config changes. */
export const LocalGrader = createContext(false);
export const useBeat = () => {
  const c = useContext(BeatContext);
  if (!c) throw new Error("beats render inside a BeatContext");
  return c;
};
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

export function useAction(next: Action) {
  const { action } = useBeat();
  const latest = useLatest(next);
  const key = JSON.stringify(next); // the words on the buttons; what they run is read when pressed
  useEffect(() => {
    if (next) action({
      ...next,
      ...("run" in next ? { run: () => { const now = latest.current; if (now && "run" in now) now.run(); } } : {}),
      ...(next.other ? { other: { label: next.other.label, run: () => latest.current?.other?.run() } } : {}),
    });
    return () => action(null);
  }, [action, key, latest]);
}

/** What this tab remembers across a refresh. A framed page may have no storage at all. */
export const remembered = <T,>(key: string, fallback: T): T => {
  try { const v = sessionStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
};
export const remember = (key: string, value: unknown) => { try { sessionStorage.setItem(key, JSON.stringify(value)); } catch {} };

export const useReadyNow = () => {
  const { ready } = useBeat();
  useEffect(() => ready(true), [ready]);
};

// Deterministic shuffle so option order is stable per card per day but not memorable across days.
export function shuffle<T>(items: T[], seed: string): { item: T; from: number }[] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const rand = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
  const out = items.map((item, from) => ({ item, from }));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
