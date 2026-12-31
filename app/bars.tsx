import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** The element's width, or 0 before the first measure. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const read = () => setW(el.clientWidth);
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export const COL_GAP = 3;

// Whether every column can hold its own value on one line and its label in three. If not, the parts become rows.
export function columnsFit(width: number, parts: { label: string; value: string }[], count = parts.length) {
  const need = Math.max(56, ...parts.flatMap(({ label, value }) => [value.length * 9 + 8, (label.length * 6.6) / 3 + 8, ...label.split(/\s+/).map((w) => w.length * 7)]));
  return need * count + COL_GAP * (count - 1) <= width;
}

const VALUE = "tnum shrink-0 whitespace-nowrap text-center text-[16px] leading-7 font-semibold";

// The part of a column that is gone: a dashed outline standing on what is left, whose value it holds.
export const Lost = ({ value, share }: { value: string; share: number }) => (
  <span className="rise flex items-end justify-center rounded-t-[10px] border border-b-0 border-dashed border-miss" style={{ height: `${share * 100}%` }}><span className={VALUE}>{value}</span></span>
);

// A column's bar, as a share of the drawing's height, with its value on top of it (or inside, when the bar has a lost part).
export function Column({ value, share, className = "", children }: { value?: string; share: number; className?: string; children: ReactNode }) {
  return (
    <span className="flex h-(--draw-h) min-w-0 flex-col justify-end">
      {value !== undefined && <span className={`${VALUE} ${className}`}>{value}</span>}
      <span className="flex min-h-0 flex-col transition-[height] duration-500 ease-[var(--ease-drawer)] motion-reduce:transition-none" style={{ height: `calc((100% - 1.75rem) * ${share})` }}>{children}</span>
    </span>
  );
}

// The label under a column, on the drawing's baseline. A fixed width keeps it from rewrapping while columns move.
export function ColumnLabel({ width, className = "text-fg-2", children }: { width?: number; className?: string; children: string }) {
  return (
    <span className="min-w-0 overflow-hidden border-t border-line-strong pt-2">
      <span className={`wrap-balance block px-1 text-center text-[13px] leading-snug transition-opacity duration-300 ${className}`} style={{ width }}>{children}</span>
    </span>
  );
}

// A quantity as a row: its label, its value and a bar on a common scale. `change` is the part past `share`: lit when it
// was gained, a dashed outline when it was lost.
export function Row({ label, value, share, tone, accent, change }: { label: string; value: string; share: number; tone: string; accent?: boolean; change?: { share: number; up: boolean } }) {
  return (
    <span className="block">
      <span className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className={`min-w-0 text-[13px] leading-snug ${accent ? "text-accent" : "text-fg-2"}`}>{label}</span>
        <span className={`tnum shrink-0 text-[16px] font-semibold leading-tight ${accent ? "text-accent" : ""}`}>{value}</span>
      </span>
      <span className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-surface">
        <span className={`block h-full rounded-full transition-[width] duration-500 ease-[var(--ease-drawer)] motion-reduce:transition-none ${tone}`} style={{ width: `${share * 100}%` }} />
        {change && <span className={`block h-full ${change.up ? "bg-accent" : "border border-dashed border-miss"}`} style={{ width: `${change.share * 100}%` }} />}
      </span>
    </span>
  );
}

/** The largest total at any stop of the slider, or null when one goes below zero: a bar can't show that. */
export function totalsPeak(fns: ((x: number) => number)[], param?: { min: number; max: number; initial: number; step?: number }): number | null {
  const { min, max, initial } = param ?? { min: 0, max: 0, initial: 0 };
  // Real stops only, as card.ts checks them: a value between stops may be infinite.
  const step = param?.step && param.step > 0 ? param.step : (max - min) / 64;
  const count = step > 0 ? Math.floor((max - min) / step + 1e-9) : 0;
  const stride = Math.max(1, Math.ceil(count / 2000));
  const xs = [initial, min + count * step]; // max itself may be off the step grid
  for (let k = 0; k <= count; k += stride) xs.push(min + k * step);
  const all = fns.flatMap((f) => xs.map((x) => f(x))).filter(Number.isFinite);
  const top = Math.max(0, ...all) || 1;
  return all.some((v) => v < -1e-9 * top) ? null : top; // 0.7 - 7 * 0.1 lands just under zero
}

// Two totals, one line each on a shared scale, so a budget shows how far the request runs past it.
export function Totals({ items, peak }: { items: { label: string; value: string; amount: number; accent?: boolean }[]; peak: number | null }) {
  return (
    <dl className={`rise mt-3 grid grid-cols-[minmax(0,1fr)_max-content] items-center gap-x-3 gap-y-1.5 max-[300px]:grid-cols-1 ${peak === null ? "" : "min-[400px]:grid-cols-[fit-content(45%)_minmax(0,1fr)_max-content]"}`}>
      {items.map((t, i) => (
        <div key={i} className="contents">
          <dt className={`min-w-0 text-[13px] leading-snug ${t.accent ? "text-accent" : "text-fg-2"}`}>{t.label}</dt>
          {peak !== null && <dd className="h-2 overflow-hidden rounded-full bg-surface max-[400px]:hidden" aria-hidden>
            <div className={`h-full rounded-full ${t.accent ? "bg-accent" : "bg-fg/45"}`} style={{ width: `${(Math.max(0, t.amount) / peak) * 100}%` }} />
          </dd>}
          <dd className={`tnum text-right text-num max-[300px]:mb-1.5 max-[300px]:text-left font-semibold leading-tight tracking-[-0.03em] ${t.accent ? "text-accent" : ""}`}>{t.value}</dd>
        </div>
      ))}
    </dl>
  );
}
