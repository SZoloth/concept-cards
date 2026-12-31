import type { Card } from "../src/card.ts";
import type { MapRow, RunCheckProps } from "../src/code/types.ts";
import { remember, remembered } from "./beat.ts";
import type { CodeAnswer } from "./reviews.ts";

// The try-it page has no server and no model. This stands in for the endpoints a code check talks to, so each answer is marked by
// the person who wrote it. Answers stay in the tab, so a refresh doesn't lose them.

export const FLAG_WORDS: Record<string, string> = { unfair: "not fair", trivial: "too easy", wrong: "the answer is wrong" };
type Entry = Pick<CodeAnswer, "words" | "ms"> & { mark: "right" | "wrong" | null; flag: string | null };
export type Played = Entry & { id: string; title: string; file: string };

export const checkProps = (card: Card) => card.spec.elements.check!.props as unknown as RunCheckProps;

export function demoServer(cards: Card[]) {
  const key = `cc-demo-${cards.map((c) => c.id).join()}`;
  const entries = remembered<Record<string, Entry>>(key, {});
  const handle = (path: string, body: any): object | null => {
    const e = entries[body.id];
    if (path === "/api/code-answer") {
      const idk = body.words === null;
      entries[body.id] ??= { words: body.words, ms: body.ms, mark: idk ? "wrong" : null, flag: null };
      return { saved: idk, grade: idk ? { verdict: "wrong", got: "", missed: "" } : null };
    }
    if (!e) return null;
    if (path === "/api/code-mark") { e.mark = body.verdict; return { saved: true }; }
    if (path === "/api/code-flag") { e.flag = body.reason; return {}; }
    return null;
  };
  return {
    fetch: async (path: string | URL | Request, init?: RequestInit) => {
      const out = handle(String(path), JSON.parse(String(init?.body ?? "{}")));
      remember(key, entries);
      return new Response(JSON.stringify({ ok: !!out, ...out }), { status: out ? 200 : 404 });
    },
    played: (): Played[] => cards.flatMap((c) => {
      const e = entries[c.id], p = checkProps(c);
      return e ? [{ id: c.id, title: p.title, file: p.file, ...e }] : [];
    }),
  };
}

export const seconds = (ms: number) => `${Math.max(1, Math.round(ms / 1000))} s`;

/** The map a team would see: each file's checks, and how many this person explained. */
export function demoMap(played: Played[]): MapRow[] {
  const rows = new Map<string, MapRow>();
  for (const p of played) {
    const r = rows.get(p.file) ?? { file: p.file, checks: 0, explained: 0 };
    rows.set(p.file, { ...r, checks: r.checks + 1, explained: r.explained + Number(p.mark === "right") });
  }
  return [...rows.values()];
}

/** What the person typed and pressed on this page, and nothing else. */
export const answersJson = (played: Played[]) =>
  JSON.stringify({ had: played.filter((p) => p.mark === "right").length, of: played.length, answers: played.map(({ id, words, mark, ms, flag }) => ({ id, words, mark, ms, flag })) }, null, 2);
