import { createContext, useContext, useEffect } from "react";
import type { Card } from "../src/card.ts";

export type Mode = "learn" | "review";
export type Answer = { optionIndex: number; correct: boolean; misconception: string | null };
// active: this beat is the one on screen, so it may listen to the keyboard. Stacked and hidden beats are not.
export type BeatCtx = { card: Card; mode: Mode; ready: (done: boolean) => void; onAnswer: (a: Answer) => void; active: boolean };

export const BeatContext = createContext<BeatCtx | null>(null);
export const useBeat = () => {
  const c = useContext(BeatContext);
  if (!c) throw new Error("beats render inside a BeatContext");
  return c;
};
// Beats with nothing to do are ready the moment they show.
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
