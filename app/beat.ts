import { createContext, useContext, useEffect, useRef } from "react";
import type { Card } from "../src/card.ts";

export type Mode = "learn" | "review";
export type Answer = { optionIndex: number; correct: boolean; misconception: string | null };
export type Action = { label: string; run: () => void } | { hint: string } | null;
export type BeatCtx = { card: Card; mode: Mode; ready: (done: boolean) => void; action: (a: Action) => void; onAnswer: (a: Answer) => void; active: boolean };

export const BeatContext = createContext<BeatCtx | null>(null);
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

export function useAction(next: { label: string; run: () => void } | { hint: string } | null) {
  const { action } = useBeat();
  const run = useLatest(next && "run" in next ? next.run : null);
  const key = next ? ("run" in next ? `run:${next.label}` : `hint:${next.hint}`) : null;
  useEffect(() => {
    if (!next) action(null);
    else action("run" in next ? { label: next.label, run: () => run.current?.() } : { hint: next.hint });
    return () => action(null);
  }, [action, key, run]);
}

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
