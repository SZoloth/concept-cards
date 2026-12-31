import { useRef, type KeyboardEvent } from "react";
import type { Prompt } from "../src/session.ts";
import { TermText } from "./terms.tsx";

type Game = Extract<Prompt, { kind: "matrix-pick" }>;
export type Cell = [number, number];

const MOVES: Record<string, Cell> = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1] };

/** Two players' choices and what each outcome pays. Each payoff sits nearest the player it belongs to: the row player's
 *  at the left, by the row names, and the column player's at the top, by the column names. */
export function Payoffs({ game, cell, pick, set }: { game: Game; cell: Cell | null; pick: (c: Cell) => void; set: (c: Cell) => void }) {
  const grid = useRef<HTMLDivElement>(null);
  const { rows, cols, cells } = game;
  const row = game.players?.row ?? "Row", col = game.players?.col ?? "Column";
  const long = cells.flat(2).some((x) => x.length > 3);
  const at = (c: Cell) => c[0] * cols.length + c[1];
  const keys = (e: KeyboardEvent) => {
    const d = MOVES[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const [r, c] = cell ?? [0, 0];
    const next: Cell = cell ? [(r + d[0] + rows.length) % rows.length, (c + d[1] + cols.length) % cols.length] : [0, 0];
    set(next);
    grid.current?.querySelectorAll<HTMLElement>('[role="radio"]')[at(next)]?.focus();
  };
  return (
    <div ref={grid} data-matrix role="radiogroup" aria-label={`Outcomes for ${row} and ${col}`} onKeyDown={keys} style={{ ["--n" as string]: cols.length }}
      className="mt-5 grid max-w-[520px] grid-cols-[fit-content(34%)_repeat(var(--n),minmax(0,1fr))] gap-1.5 text-[13px] leading-tight max-[300px]:text-[11px] max-[300px]:grid-cols-[repeat(var(--n),minmax(0,1fr))]">
      <span className="self-end pb-1 pr-2 text-fg-3 max-[300px]:hidden" aria-hidden>{row} ↓</span>
      <span className="col-[span_var(--n)] pb-1 text-center text-accent" aria-hidden>{col} →</span>
      <span className="max-[300px]:hidden" />
      {cols.map((c) => <span key={c} className="wrap-balance min-w-0 self-end pb-0.5 text-center text-accent" aria-hidden><TermText text={c} /></span>)}
      {rows.map((r, i) => (
        <div key={r} className="contents">
          <span className="min-w-0 self-center pr-2 font-medium max-[300px]:col-span-full max-[300px]:pt-1" aria-hidden><TermText text={r} /></span>
          {cols.map((c, j) => {
            const on = cell?.[0] === i && cell[1] === j;
            const [mine, theirs] = cells[i]![j]!;
            return (
              <button key={c} type="button" role="radio" aria-checked={on} tabIndex={(cell ? on : i + j === 0) ? 0 : -1} onClick={() => pick([i, j])}
                aria-label={`${row}: ${r}. ${col}: ${c}. Payoffs: ${row} ${mine}, ${col} ${theirs}`}
                className={`press tnum relative h-[60px] min-w-0 max-[300px]:h-12 rounded-xl font-semibold ${long ? "text-[13px] max-[300px]:text-[11px]" : "text-[17px]"} ${on ? "bg-accent-soft shadow-[inset_0_0_0_1.5px_var(--accent)]" : "bg-surface shadow-[inset_0_0_0_1px_var(--line)] hover:shadow-[inset_0_0_0_1px_var(--line-strong)]"}`}>
                <span className="absolute bottom-1.5 left-2.5 max-[300px]:left-1.5">{mine}</span>
                <span className="absolute right-2.5 top-1.5 text-accent max-[300px]:right-1.5">{theirs}</span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
