import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type FC, type ReactNode } from "react";
import type { z } from "zod";
import type { components } from "../src/catalog.ts";
import type { TermCheckProps } from "../src/termcards.ts";
import { compile, GUESS_START, guessScale, guessClose } from "../src/expr.ts";
import { fmt, squash, type Format } from "../src/format.ts";
import { Inline } from "./inline.tsx";
import { InControl, TermText, useTerms } from "./terms.tsx";
import { lookup, matcher } from "../src/glossary.ts";
import { LocalGrader, shuffle, useAction, useBeat, useLatest, useReadyNow, type Answer, type BeatCtx } from "./beat.ts";
import { ownBelief } from "../src/belief.ts";
import { MethodBeat } from "./method.tsx";
import { RunCheck } from "./code.tsx";
import { Interactive } from "./frame.tsx";
import { COL_GAP, Column, ColumnLabel, columnsFit, Row, Totals, totalsPeak, useWidth } from "./bars.tsx";
import { FIELD, WordsBox } from "./chrome.tsx";
import { savedReview } from "./reviews.ts";
import { Delta, Dots, Loop, Matrix, Plot, Scene, Trace } from "./primitives.tsx";

type C = typeof components;
type P<K extends keyof C> = z.infer<C[K]["props"]>;

export const Headline = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <h2 className={`wrap-balance text-head font-semibold leading-[1.15] tracking-[-0.03em] ${className}`}>{children}</h2>
);
export const Kicker = ({ children }: { children: ReactNode }) => <div className="drawing-title mb-3 min-w-0 text-[13px] text-fg-3">{children}</div>;
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** "Your model" only when the belief is the learner's own words; a belief from a gap or an article is a common guess. */
export function useOwnBelief() {
  const { card } = useBeat();
  return useMemo(() => ownBelief(card), [card]);
}
const modelName = (own: boolean) => (own ? "Your model" : "Common guess");
export const Drawn = ({ tail = "." }: { tail?: string }) => <>{useOwnBelief() ? "This draws what you said" : "This draws a common guess"}{tail}</>;

export function ModelToggle({ real, set }: { real: boolean; set: (r: boolean) => void }) {
  const { active } = useBeat();
  const own = useOwnBelief();
  useEffect(() => {
    if (!active) return;
    const on = (e: KeyboardEvent) => { if (e.key === "m" && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey) set(!real); };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [active, real, set]);
  return (
    <div className="relative inline-grid shrink-0 grid-cols-2 rounded-full bg-raised p-[3px] text-[12px] max-[300px]:flex max-[300px]:w-full" role="tablist" aria-label="View">
      <span aria-hidden className="absolute inset-y-[3px] left-[3px] w-[calc(50%-3px)] rounded-full bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.3)] transition-transform duration-300 ease-[var(--ease-drawer)] max-[300px]:hidden"
        style={{ transform: real ? "translateX(100%)" : "none" }} />
      {[modelName(own), "What happens"].map((t, i) => (
        <button key={t} type="button" role="tab" aria-selected={real === (i === 1)} onClick={() => set(i === 1)}
          className={`relative whitespace-nowrap rounded-full px-3 py-1 leading-tight transition-colors [overflow-wrap:normal] max-[300px]:flex-1 max-[300px]:whitespace-normal max-[300px]:px-1.5 ${real === (i === 1) ? "text-fg max-[300px]:bg-surface" : "text-fg-3 hover:text-fg-2"}`}>{t}</button>
      ))}
    </div>
  );
}

export function Header({ title, real, set, belief }: { title: string; real: boolean; set: (r: boolean) => void; belief: boolean }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 [&>*]:mb-3">
      <div className="drawing-title min-w-0 flex-1 basis-[min(100%,12rem)] text-[13px] text-fg-3">{title}</div>
      {belief && <div className="max-[300px]:w-full"><ModelToggle real={real} set={set} /></div>}
    </div>
  );
}

export function Slider({ p, x, set, autoFocus }: { p: { label: string; min: number; max: number; step: number; format?: Format }; x: number; set: (x: number) => void; autoFocus?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const { active, explore } = useBeat();
  useEffect(() => { if (active && autoFocus) ref.current?.focus({ preventScroll: true }); }, [active, autoFocus]);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={`param-${p.label}`} className="min-w-0 text-[13px] text-fg-3">{p.label}</label>
        <span className="tnum shrink-0 text-[15px] font-semibold">{fmt(x, p.format)}</span>
      </div>
      <input ref={ref} id={`param-${p.label}`} type="range" min={p.min} max={p.max} step={p.step} value={x} onChange={(e) => { set(+e.target.value); explore?.(p.label, fmt(+e.target.value, p.format)); }}
        style={{ ["--fill" as string]: `${((x - p.min) / (p.max - p.min)) * 100}%` }} />
    </div>
  );
}

export type Mark = "idle" | "ok" | "miss" | "answer" | "dim" | "chosen";
export function Option({ mark, hint, onClick, why, children }: { mark: Mark; hint: string; onClick: () => void; why?: string; children: string }) {
  const tone: Record<Mark, string> = {
    idle: "text-fg hover:bg-surface",
    ok: "text-ok bg-ok-soft",
    miss: "text-miss bg-miss-soft nope",
    answer: "text-ok",
    dim: "text-fg-3",
    chosen: "text-fg bg-surface",
  };
  const glyph = mark === "ok" || mark === "answer" ? "✓" : mark === "miss" ? "✕" : mark === "chosen" ? "•" : hint;
  return (
    <button type="button" disabled={mark !== "idle"} onClick={onClick}
      className={`press bleed flex w-[calc(100%+2*var(--gutter))] items-start gap-3 border-t border-line py-3.5 text-left disabled:cursor-default ${tone[mark]}`}>
      <span className={`mt-[3px] w-4 shrink-0 text-center font-mono text-[12px] ${mark === "idle" || mark === "dim" ? "text-fg-3" : ""}`}>{glyph}</span>
      <span className="min-w-0">
        <span className="wrap-pretty block text-[16px] leading-snug"><InControl><Inline text={children} /></InControl></span>
        {why && <span className="rise mt-1.5 block text-[14px] leading-snug text-fg-2"><Inline text={why} /></span>}
      </span>
    </button>
  );
}

// Number keys answer the beat on screen; callers pass enabled only for the active beat.
export function useNumberKeys(count: number, pick: (n: number) => void, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("textarea")) return;
      const n = Number(e.key) - 1;
      if (n >= 0 && n < count) pick(n);
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  });
}

const PART_TONE = { through: ["bg-fg/14", "bg-fg/24", "bg-fg/34"], kept: ["bg-accent"], neutral: ["bg-fg/45"] } as const;

function Claim({ props }: { props: P<"Claim"> }) {
  useReadyNow();
  const own = useOwnBelief();
  return (
    <section className="flex min-h-[min(62dvh,560px)] flex-col justify-center">
      <Kicker>{own ? "You said" : "A common guess"}</Kicker>
      <h1 className="wrap-balance text-quote font-semibold leading-[1.12] tracking-[-0.035em]">{own ? `“${props.quote}”` : props.quote}</h1>
      {props.setup && <p className="wrap-pretty mt-6 text-[16px] text-fg-2"><Inline text={props.setup} /></p>}
    </section>
  );
}

/** One part of a Split: a button only when the question asks for a tap. */
function Part({ tap, hidden, className, children }: { tap: { disabled: boolean; onClick: () => void } | null; hidden: boolean; className: string; children: ReactNode }) {
  return tap
    ? <button type="button" {...tap} aria-hidden={hidden || undefined} className={`text-left enabled:cursor-pointer ${className}`}>{children}</button>
    : <div aria-hidden={hidden || undefined} className={className}>{children}</div>;
}

function Split({ props }: { props: P<"Split"> }) {
  const { ready } = useBeat();
  const [x, setX] = useState(props.param?.initial ?? 0);
  const [real, setReal] = useState(!props.model);
  const [pick, setPick] = useState<number | null>(null);
  const fns = useMemo(() => props.parts.map((p) => compile(p.expr)), [props.parts]);
  const totals = useMemo(() => (props.totals ?? []).map((t) => ({ ...t, f: compile(t.expr) })), [props.totals]);
  // The totals' scale holds still while the slider moves, so both bars show their own growth.
  const totalPeak = useMemo(() => totalsPeak(totals.map((t) => t.f), props.param), [totals, props.param]);
  const values = fns.map((f) => Math.max(0, f(x)));
  const peak = Math.max(...values) || 1;
  const [box, width] = useWidth<HTMLDivElement>();
  // Measured over the slider's whole range, so dragging it never swaps columns for rows.
  const widest = useMemo(() => {
    const { min, max } = props.param ?? { min: 0, max: 0 };
    return props.parts.map((p, i) => ({
      label: p.label,
      value: Array.from({ length: 17 }, (_, n) => fmt(Math.max(0, fns[i]!(min + ((max - min) * n) / 16)), props.format)).reduce((a, v) => (v.length > a.length ? v : a)),
    }));
  }, [props.parts, props.param, props.format, fns]);
  const columns = !width || columnsFit(width, widest);
  const answered = !props.ask || pick === props.ask.answer;
  useEffect(() => ready(answered && real), [ready, answered, real]);
  let through = 0;
  const tones = props.parts.map((p) => (p.role === "through" ? PART_TONE.through[through++ % 3] : PART_TONE[p.role][0]));
  const asking = !!props.ask && real && pick !== props.ask.answer;
  useAction(!real ? { label: "See what happens", run: () => setReal(true) } : asking ? { hint: "Tap a bar" } : null);
  const modelValue = props.model ? (props.model.value ?? values[props.model.part]!) : 0;
  const ring = (i: number) => (pick === i ? (i === props.ask?.answer ? "ring-2 ring-ok" : "nope ring-2 ring-miss") : "");
  const parts = props.parts.map((p, i) => {
    const belief = !real && i === props.model?.part;
    const value = belief ? modelValue : values[i]!;
    return {
      belief,
      shown: real || belief,
      kept: p.role === "kept" && real,
      empty: belief && value === 0,
      label: belief ? `“${props.model!.label}”` : p.label,
      value: fmt(value, props.format),
      tone: belief ? "bg-fg/30" : tones[i]!,
      share: belief ? 0.8 : real && value > 0 ? Math.max(0.02, value / peak) : 0,
    };
  });
  const tap = (i: number) => (props.ask ? { disabled: !asking, onClick: () => setPick(i) } : null);
  return (
    <section>
      <Header title={props.title} real={real} set={(r) => { setReal(r); setPick(null); }} belief={!!props.model} />
      {/* Every part carries its own value and label, so a bar never waits for a legend further down the page. */}
      <div ref={box} data-layout={columns ? "columns" : "rows"}
        className={columns ? "grid grid-rows-[auto_auto] gap-x-[3px] transition-[grid-template-columns] duration-500 ease-[var(--ease-drawer)] motion-reduce:transition-none" : "flex flex-col gap-y-3.5"}
        style={columns ? { gridTemplateColumns: parts.map((p) => (p.shown ? "minmax(0,1fr)" : "minmax(0,0fr)")).join(" ") } : undefined}>
        {parts.map((p, i) => columns ? (
          <Part key={i} tap={tap(i)} className={`group row-span-2 grid min-w-0 grid-rows-subgrid ${p.shown ? "" : "overflow-hidden"}`} hidden={!p.shown}>
            <Column value={p.value} share={p.share} className={`transition-opacity duration-300 ${p.shown ? "" : "opacity-0"} ${p.kept ? "text-accent" : ""}`}>
              <span className={`h-full rounded-t-[10px] rounded-b-[3px] transition-[background-color] duration-500 group-enabled:group-hover:brightness-125 ${p.empty ? "border border-dashed border-line-strong" : p.tone} ${p.kept ? "shadow-[0_0_48px_-12px_var(--accent)]" : ""} ${ring(i)}`} />
            </Column>
            <ColumnLabel width={width && !p.belief ? (width - COL_GAP * (parts.length - 1)) / parts.length : undefined} className={`${p.shown ? "" : "opacity-0"} ${p.kept ? "text-accent" : "text-fg-2"}`}>{p.label}</ColumnLabel>
          </Part>
        ) : p.shown && (
          <Part key={i} tap={tap(i)} hidden={false} className={`-m-1.5 rounded-lg p-1.5 enabled:hover:bg-surface ${ring(i)}`}>
            <Row label={p.label} value={p.value} share={p.empty ? 0 : p.share} tone={p.tone} accent={p.kept} />
          </Part>
        ))}
      </div>
      {props.param && <div className="mt-7"><Slider p={props.param} x={x} set={setX} autoFocus={real} /></div>}
      {totals.length === 1 && real && (
        <div className="rise mt-6 border-t border-line pt-5">
          <div className="text-[13px] text-fg-3">{totals[0]!.label}</div>
          <div className={`tnum text-stat font-semibold leading-tight tracking-[-0.035em] ${totals[0]!.accent ? "text-accent" : ""}`}>{fmt(totals[0]!.f(x), props.format)}</div>
        </div>
      )}
      {totals.length === 2 && real && <Totals peak={totalPeak} items={totals.map((t) => ({ label: t.label, accent: t.accent, amount: t.f(x), value: fmt(t.f(x), props.format) }))} />}
      {props.ask && real && (
        <div className="mt-7">
          <p className="text-[16px] font-medium">{props.ask.question} <span className="font-normal text-fg-3">Tap a bar.</span></p>
          {pick !== null && (
            <p className={`rise mt-2 ${pick === props.ask.answer ? "text-ok" : "text-miss"}`}>
              {pick === props.ask.answer ? "Right." : <Inline text={props.ask.wrong} />}
              {pick !== props.ask.answer && <> <button type="button" className="text-fg-3 underline underline-offset-2" onClick={() => setPick(null)}>Try again</button></>}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function Flow({ props }: { props: P<"Flow"> }) {
  const { ready } = useBeat();
  const [real, setReal] = useState(!props.model);
  useEffect(() => ready(real), [ready, real]);
  useAction(!real ? { label: "See what happens", run: () => setReal(true) } : null);
  const layout = useMemo(() => layoutFlow(props.nodes, props.edges, props.model?.edges ?? []), [props.nodes, props.edges, props.model?.edges]);
  const maxV = Math.max(...props.edges.map((e) => e.value));
  const focus = real ? props.focus : (props.model?.focus ?? props.focus);
  const nodeLabel = (id: string) => props.nodes.find((n) => n.id === id)?.label;
  const crop = useCrop(layout);
  const lift = (v: number) => (props.values === false ? 6 : Math.max(2, (v / maxV) * 26)) / 2;
  const valueText = (v: number) => (props.values === false ? undefined : fmt(v, props.format));
  const spots = useMemo(() => placeLabels(layout, layout.edges.map((e) => ({ ...e, value: valueText(e.value), lift: lift(e.value) }))),
    [layout, props.values, props.format, maxV]);
  const modelSpots = useMemo(() => placeLabels(layout, layout.modelEdges.map((e) => ({ ...e, value: undefined, lift: 1.5 }))), [layout]);
  return (
    <section>
      <Header title={props.title} real={real} set={setReal} belief={!!props.model} />
      <HScroll contain center={(() => { const n = layout.nodes.find((x) => x.id === focus); return n ? (n.x + layout.nodeW / 2) / layout.w : undefined; })()}>
      <svg ref={crop.ref} viewBox={`0 ${crop.y} ${layout.w} ${crop.h}`} className="block" style={spill(Math.round(layout.w * MIN_SCALE))} role="img"
        aria-label={(real ? props.edges : (props.model?.edges ?? [])).map((e) => `${nodeLabel(e.from)} to ${nodeLabel(e.to)}: ${e.label}`).join(". ")}>
        <g className="transition-opacity duration-500" style={{ opacity: real ? 1 : 0 }}>
          {layout.edges.map((e, i) => {
            const width = props.values === false ? 6 : Math.max(2, (e.value / maxV) * 26);
            const dots = props.values === false ? 4 : Math.max(2, Math.round((e.value / maxV) * 9));
            return (
              <g key={i}>
                <path d={e.d} fill="none" stroke="var(--line-strong)" strokeWidth={width} strokeLinecap="round" />
                {real && Array.from({ length: dots }, (_, n) => (
                  <circle key={n} r={2.2} fill="var(--fg)" opacity={0.6} className="flow-dot" style={{ offsetPath: `path("${e.d}")`, animationDelay: `${(-n / dots) * 1.8}s` }} />
                ))}
              </g>
            );
          })}
        </g>
        <g className="transition-opacity duration-500" style={{ opacity: real ? 0 : 1 }}>
          {layout.modelEdges.map((e, i) => (
            <path key={i} d={e.d} fill="none" stroke={e.holds ? "var(--line-strong)" : "var(--wrong)"} strokeOpacity={e.holds ? 1 : 0.6} strokeWidth={3} strokeDasharray={e.holds ? undefined : "5 5"} strokeLinecap="round" />
          ))}
        </g>
        {layout.nodes.map((n) => {
          const on = n.id === focus;
          const note = !real && n.id === focus && props.model?.note ? props.model.note : n.note;
          const touched = real || !props.model?.edges?.length || props.model.edges.some((e) => e.from === n.id || e.to === n.id) || on;
          return (
            <g key={n.id} className="transition-opacity duration-500" style={{ opacity: touched ? 1 : 0.5 }}>
              <rect x={n.x} y={n.y} width={layout.nodeW} height={NODE_H} rx={12} fill={touched ? "var(--raised)" : "none"} stroke={on ? "var(--accent)" : "var(--line-strong)"} strokeWidth={on ? 1.5 : 1} strokeDasharray={touched ? undefined : "4 3"} />
              <text x={n.x + layout.nodeW / 2} y={n.y + (note ? 22 : 30)} textAnchor="middle" className="fill-fg text-[11px] font-semibold">{n.label}</text>
              {note && <text x={n.x + layout.nodeW / 2} y={n.y + 38} textAnchor="middle" className={`text-[11px] ${on ? "fill-accent" : "fill-fg-3"}`}>{note}</text>}
            </g>
          );
        })}
        <g className="transition-opacity duration-500" style={{ opacity: real ? 1 : 0 }}>
          {layout.edges.map((e, i) => (
            <EdgeLabel key={i} spot={spots[i]!} value={valueText(e.value)} label={e.label} />
          ))}
        </g>
        <g className="transition-opacity duration-500" style={{ opacity: real ? 0 : 1 }}>
          {layout.modelEdges.map((e, i) => <EdgeLabel key={i} spot={modelSpots[i]!} label={e.label} tone={e.holds ? undefined : "miss"} />)}
        </g>
      </svg>
      </HScroll>
      {props.model && !real && <p className="mt-5 text-fg-2"><Drawn /></p>}
      {real && props.caption && <p className="wrap-pretty rise mt-5 text-fg-2"><Inline text={props.caption} /></p>}
    </section>
  );
}

function Guess({ props }: { props: P<"Guess"> }) {
  const { ready } = useBeat();
  const log = props.scale === "log";
  const { toT, fromT } = guessScale(props.min, props.max, log);
  const [t, setT] = useState(GUESS_START);
  const [locked, setLocked] = useState(false);
  const { active } = useBeat();
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (active && !locked) ref.current?.focus({ preventScroll: true }); }, [active, locked]);
  useEffect(() => ready(locked), [ready, locked]);
  useAction(!locked ? { label: "Lock in my guess", run: () => setLocked(true) } : null);
  const g = fromT(t);
  const ratio = Math.max(g, props.answer) / Math.min(g, props.answer);
  const close = guessClose(g, props.answer, props.min, props.max, log);
  return (
    <section>
      <Headline>{props.question}</Headline>
      <div className={`mt-[7vh] tnum text-center text-big font-semibold leading-none tracking-[-0.04em] transition-colors duration-300 ${locked ? "text-fg-3" : ""}`}>{fmt(g, props.format)}</div>
      <div className="relative mt-8">
        <input ref={ref} type="range" min={0} max={1} step={0.002} value={t} disabled={locked} aria-label="Your guess" aria-valuetext={fmt(g, props.format)}
          onChange={(e) => setT(+e.target.value)} style={{ ["--fill" as string]: `${t * 100}%` }} />
        {locked && (
          <span className="rise pointer-events-none absolute top-1/2 h-8 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_16px_var(--accent)]" style={{ left: `${toT(props.answer) * 100}%` }} />
        )}
      </div>
      <div className="mt-1 flex justify-between text-[12px] text-fg-3"><span>{fmt(props.min, props.format)}</span><span>{fmt(props.max, props.format)}</span></div>
      {locked && (
        <div className="rise mt-8">
          <div className="tnum text-stat font-semibold leading-tight tracking-[-0.035em] text-accent"><CountUp to={props.answer} format={props.format} /></div>
          <p className="mt-1 text-fg-2">
            {close ? "Close." : log && props.answer > 0 ? `Your guess was ${ratio.toFixed(ratio < 10 ? 1 : 0)}× too ${g > props.answer ? "high" : "low"}.` : `Your guess was ${fmt(Math.abs(g - props.answer), props.format)} too ${g > props.answer ? "high" : "low"}.`}
          </p>
          <p className="wrap-pretty mt-4 text-fg-2"><Inline text={props.reveal} /></p>
        </div>
      )}
    </section>
  );
}

function Scrubber({ props }: { props: P<"Scrubber"> }) {
  useReadyNow();
  const [x, setX] = useState(props.param.initial);
  const rows = useMemo(() => props.rows.map((r) => ({ ...r, f: compile(r.expr) })), [props.rows]);
  const peak = useMemo(() => {
    let m = 0;
    for (let i = 0; i <= 64; i++) for (const r of rows) m = Math.max(m, Math.abs(r.f(props.param.min + ((props.param.max - props.param.min) * i) / 64)));
    return m || 1;
  }, [rows, props.param]);
  return (
    <section>
      <Kicker>{props.title}</Kicker>
      <div className="flex flex-col gap-5">
        {rows.map((r) => {
          const v = r.f(x);
          return (
            <div key={r.label}>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className={`tnum text-stat font-semibold leading-none tracking-[-0.035em] ${r.accent ? "text-accent" : ""}`}>{fmt(v, props.format)}</span>
                <span className="text-[13.5px] text-fg-3">{r.label}</span>
              </div>
              <div className="mt-2.5 h-2.5 overflow-hidden rounded-full bg-surface">
                <div className={`h-full rounded-full ${r.accent ? "bg-accent shadow-[0_0_24px_var(--accent)]" : "bg-fg/40"}`} style={{ width: `${Math.min(100, (Math.abs(v) / peak) * 100)}%` }} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-8"><Slider p={props.param} x={x} set={setX} autoFocus /></div>
      {props.caption && <p className="wrap-pretty mt-5 text-fg-2"><Inline text={props.caption} /></p>}
    </section>
  );
}

function Steps({ props }: { props: P<"Steps"> }) {
  const { ready } = useBeat();
  const [i, setI] = useState(0);
  const [visited, setVisited] = useState<ReadonlySet<number>>(() => new Set([0]));
  const lastStep = props.steps.length - 1;
  useEffect(() => setVisited((v) => (v.has(i) ? v : new Set(v).add(i))), [i]);
  const after = props.steps.findIndex((_, n) => n > i && !visited.has(n));
  const target = after >= 0 ? after : props.steps.findIndex((_, n) => !visited.has(n));
  const allSeen = target < 0;
  useEffect(() => ready(allSeen), [ready, allSeen]);
  useAction(!allSeen ? { label: "Next step", run: () => setI(target) } : null);
  const step = props.steps[Math.min(i, lastStep)]!;
  return (
    <section onKeyDown={(e) => {
      if (e.key === "ArrowRight") { e.preventDefault(); setI(Math.min(lastStep, i + 1)); }
      if (e.key === "ArrowLeft") { e.preventDefault(); setI(Math.max(0, i - 1)); }
    }}>
      <Kicker>{props.title}</Kicker>
      <ol className="relative flex justify-between" role="tablist">
        <span className="absolute inset-x-3 top-[13px] h-px bg-line-strong" aria-hidden />
        <span className="absolute left-3 top-[13px] h-px bg-accent transition-[width] duration-500 ease-[var(--ease-drawer)]" style={{ width: `calc((100% - 1.5rem) * ${i / lastStep})` }} aria-hidden />
        {props.steps.map((s, n) => (
          <li key={n} className="relative flex flex-col items-center">
            <button type="button" role="tab" aria-selected={n === i} aria-label={`Step ${n + 1}: ${s.label}`} onClick={() => setI(n)}
              className={`press grid size-7 place-items-center rounded-full border font-mono text-[11px] max-[300px]:size-[18px] max-[300px]:text-[9.5px] ${n === i ? "border-accent bg-accent text-canvas" : n < i ? "border-accent bg-canvas text-accent" : "border-line-strong bg-canvas text-fg-3 hover:text-fg"}`}>{n + 1}</button>
          </li>
        ))}
      </ol>
      <div key={i} className="rise mt-8 min-h-[9rem]">
        <Headline className="text-sub">{step.label}</Headline>
        <p className="wrap-pretty mt-2 text-fg-2"><Inline text={step.body} /></p>
        {step.code && <pre className="mt-4 overflow-x-auto rounded-xl bg-surface p-3.5 font-mono text-[12.5px] leading-relaxed [overflow-wrap:normal]">{step.code}</pre>}
      </div>
    </section>
  );
}

function Order({ props }: { props: P<"Order"> }) {
  const { card, ready } = useBeat();
  const [items, setItems] = useState(() => {
    const s = shuffle(props.items, card.id + props.prompt).map((x) => x.from);
    return s.every((v, n) => v === n) ? [...s.slice(1), s[0]!] : s;
  });
  const [checked, setChecked] = useState(false);
  useEffect(() => ready(checked), [ready, checked]);
  useAction(!checked ? { label: "Check the order", run: () => setChecked(true) } : null);
  const right = items.every((v, n) => v === n);
  const move = (n: number, d: number) => {
    const m = n + d;
    if (m < 0 || m >= items.length) return;
    const next = [...items];
    [next[n], next[m]] = [next[m]!, next[n]!];
    setItems(next);
  };
  return (
    <section>
      <Headline>{props.prompt}</Headline>
      <ol className="rows-end mt-7">
        {items.map((from, n) => (
          <li key={from} className={`bleed flex items-center gap-3 border-t border-line py-1.5 max-[300px]:gap-1.5 ${checked ? (from === n ? "text-ok" : "text-miss") : ""}`}>
            <span className="tnum w-4 font-mono text-[12px] text-fg-3 max-[300px]:hidden">{checked ? (from === n ? "✓" : "✕") : n + 1}</span>
            <span className="wrap-pretty min-w-0 flex-1 py-1.5"><Inline text={props.items[from]!} /></span>
            {!checked && (
              <span className="flex max-[300px]:flex-col">
                {([-1, 1] as const).map((d) => (
                  <button key={d} type="button" aria-label={`Move "${props.items[from]}" ${d < 0 ? "up" : "down"}`} disabled={n + d < 0 || n + d >= items.length}
                    onClick={() => move(n, d)} className="press grid size-9 place-items-center rounded-full text-fg-3 hover:bg-surface hover:text-fg disabled:opacity-20 max-[300px]:size-7">
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={d > 0 ? "rotate-180" : ""}><path d="M6 2.5 2.5 6.5h7L6 2.5Z" fill="currentColor" /></svg>
                  </button>
                ))}
              </span>
            )}
          </li>
        ))}
      </ol>
      {checked && (
        <p className="rise wrap-pretty mt-5 text-fg-2"><span className={right ? "text-ok" : "text-miss"}>{right ? "Right order. " : "Not this order. "}</span><Inline text={props.explain} /></p>
      )}
    </section>
  );
}

function Reframe({ props }: { props: P<"Reframe"> }) {
  useReadyNow();
  return (
    <section className="flex min-h-[min(62dvh,560px)] flex-col justify-center">
      <h2 className="wrap-balance text-quote font-semibold leading-[1.12] tracking-[-0.035em] [&_strong]:font-semibold [&_strong]:text-accent"><Inline text={props.statement} /></h2>
      {props.stats && (
        <div className="mt-9 flex flex-wrap gap-x-9 gap-y-4 border-t border-line pt-6">
          {props.stats.map((s) => (
            <div key={s.label} className="min-w-0">
              <div className={`tnum text-stat font-semibold leading-tight tracking-[-0.035em] ${s.accent ? "text-accent" : "text-fg-2"}`}>{s.value}</div>
              <div className="mt-0.5 text-[12.5px] text-fg-3">{s.label}</div>
            </div>
          ))}
        </div>
      )}
      {props.detail && <p className="wrap-pretty mt-6 text-fg-2"><Inline text={props.detail} /></p>}
    </section>
  );
}

function Code({ props }: { props: P<"Code"> }) {
  useReadyNow();
  return (
    <section>
      <pre className="bleed overflow-x-auto bg-surface py-5 font-mono text-[13px] leading-relaxed [overflow-wrap:normal]">{props.code}</pre>
      <p className="wrap-pretty mt-5 text-fg-2"><Inline text={props.caption} /></p>
    </section>
  );
}

function Choice({ props }: { props: P<"Choice"> }) {
  const { card, ready, onAnswer, active, guessed } = useBeat();
  const order = useMemo(() => shuffle(props.options, `${card.id}:${props.question}:${new Date().toDateString()}`), [props.options, props.question, card.id]);
  const [picked, setPicked] = useState<number | null>(null);
  // After "I guessed" on a check, the idea waits until he says it in his own words or skips with Continue.
  const [held, setHeld] = useState<Held>(null);
  useEffect(() => ready(picked !== null && !held), [ready, picked, held]);
  const explanationEnd = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (picked === null) return;
    requestAnimationFrame(() => explanationEnd.current?.scrollIntoView({ block: "nearest", behavior: reduceMotion() ? "auto" : "smooth" }));
  }, [picked]);
  const correctAt = order.findIndex((o) => o.item.correct);
  const statements = new Map(card.misconceptions.map((m) => [m.id, m.statement]));
  const answeredSync = useRef(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const pick = (n: number) => {
    if (answeredSync.current) return;
    answeredSync.current = true;
    setPicked(n);
    const o = order[n]!;
    const a = { id: crypto.randomUUID(), optionIndex: o.from, correct: o.item.correct, misconception: o.item.correct ? null : (o.item.misconception ?? null) };
    setAnswer(a);
    if (props.role === "check") onAnswer(a);
  };
  useNumberKeys(order.length, pick, active && picked === null);
  useAction(picked === null ? { hint: "Pick an answer" } : held ? { label: "Continue", run: held.run } : null);
  const chosen = picked === null ? null : order[picked]!.item;
  const mark = (n: number): Mark => (picked === null ? "idle" : n === picked ? (n === correctAt ? "ok" : "miss") : n === correctAt ? "answer" : "dim");
  return (
    <section>
      <Kicker>{props.role === "check" ? "Check yourself" : "Predict"}</Kicker>
      <Headline><Inline text={props.question} /></Headline>
      <div className="rows-end mt-7">
        {order.map((o, n) => (
          <Option key={o.from} mark={mark(n)} hint={String(n + 1)} onClick={() => pick(n)} why={picked !== null && (n === picked || n === correctAt) ? o.item.why : undefined}>{o.item.text}</Option>
        ))}
      </div>
      {chosen && !chosen.correct && chosen.misconception && statements.get(chosen.misconception) && (
        <p className="rise wrap-pretty mt-5 text-[14px] text-fg-2">
          That pick comes from believing: <span className="text-fg"><Inline text={statements.get(chosen.misconception)!} /></span>
        </p>
      )}
      {answer && (props.explain || (answer.correct && guessed)) && (
        <AfterPick key={answer.id} answer={answer} question={props.question} options={props.options.flatMap((o) => [o.text, o.why])} check={props.role === "check"} explain={!!props.explain} hold={setHeld} />
      )}
      <div ref={explanationEnd} className="scroll-mb-32" aria-hidden />
    </section>
  );
}

// Saying the idea in your own words is the real check. A model grades it when one is set up; the tutor
// always hears it. The verdict is labeled as the model's, never the card's. After a right pick on a check, words
// that miss the idea ("Not yet.") count the pick as a guess.
/** What a model said the learner's words got and left out, one line each. */
export const GotMissed = ({ got, missed }: { got?: string; missed?: string }) => (
  <>
    {([["You got", got], ["Missing", missed]] as const).map(([label, text]) => text && (
      <p key={label} className="wrap-pretty mt-1.5 text-[14.5px] leading-snug text-fg-2 [overflow-wrap:anywhere]"><span className="mr-1.5 text-[12px] font-medium text-fg-3">{label}</span><Inline literal text={text} /></p>
    ))}
  </>
);
type Checked = { graded: boolean; verdict?: "right" | "partly" | "wrong"; got?: string; missed?: string; error?: string; scheduled?: boolean };
function OwnWords({ question, answer, onDone }: { question: string; answer?: Answer; onDone?: (r: Checked) => void }) {
  const { card } = useBeat();
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const [result, setResult] = useState<Checked | null>(null);
  const [sent, setSent] = useState("");
  const grader = useContext(LocalGrader);
  const send = async () => {
    const words = text.trim();
    if (!words || state === "busy") return;
    setState("busy");
    try {
      const of = answer ? await savedReview(answer) : undefined;
      const r = await fetch("/api/explained", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardId: card.id, question, answer: words, of }) });
      const b = await r.json();
      if (!r.ok || !b.ok) return setState("failed");
      setSent(words);
      setResult(b);
      setState("idle");
      if (b.scheduled) dispatchEvent(new CustomEvent("review-settled"));
      onDone?.(b);
    } catch {
      setState("failed");
    }
  };
  const id = `own-${card.id}`;
  if (result) {
    const tone = result.verdict === "right" ? "text-ok" : result.verdict === "wrong" ? "text-miss" : "text-fg";
    return (
      <div className="rise mt-6 border-t border-line pt-5" role="status">
        <p className="wrap-pretty text-[15px] leading-snug text-fg-2">“{sent}”</p>
        {result.graded ? (
          <>
            <p className={`mt-3 text-[16px] font-medium ${tone}`}>{result.verdict === "right" ? "That's the idea." : result.verdict === "partly" ? "Partly there." : "Not yet."}</p>
            <GotMissed got={result.got} missed={result.missed} />
            <p className="mt-2.5 text-[11.5px] text-fg-3">From a model, not the card. Your tutor sees it too.</p>
          </>
        ) : (
          <p className="mt-3 text-[14px] text-fg-2">{result.error ? "The model couldn't check it, so it went to your tutor." : "Sent to your tutor."}</p>
        )}
      </div>
    );
  }
  return (
    <div className="rise mt-6 border-t border-line pt-5">
      <label htmlFor={id} className="text-[14px] text-fg-2">Now say the idea in your own words.</label>
      <WordsBox id={id} value={text} set={setText} send={send} rows={2} maxLength={600} placeholder="One or two sentences" className={`mt-2.5 ${FIELD}`} />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className={`text-[12px] ${state === "failed" ? "text-miss" : "text-fg-3"}`} role={state === "failed" ? "alert" : undefined}>
          {state === "failed" ? "Couldn't send it. Try again." : <span className="max-[440px]:hidden"><kbd>↵</kbd> sends · <kbd>⇧↵</kbd> new line</span>}
        </span>
        <button type="button" onClick={send} disabled={!text.trim() || state === "busy"}
          className="press rounded-full bg-raised px-4 py-1.5 text-[13px] font-semibold text-fg shadow-[inset_0_0_0_1px_var(--line-strong)] disabled:opacity-35">
          {state === "busy" ? "Checking" : grader ? "Check it" : "Send to tutor"}
        </button>
      </div>
    </div>
  );
}

/** A beat that holds Continue: the pill runs `run` (a skip) before the beat counts as done. */
type Held = { run: () => void } | null;

// Everything under a pick. A right pick reached by logic or luck is not knowledge, so one optional tap says so: on a
// check the card comes back tomorrow instead of in three days (Undo takes it back within the hour), the box asks for
// the idea in his own words, and only after he answers or skips does the card show the idea and the terms the
// question leaned on. On a predict the tap only tells the tutor.
const GUESS_UNDO_MS = 3_600_000;
function AfterPick({ answer, question, options, check, explain, unpack = true, hold }: { answer: Answer; question: string; options: string[]; check: boolean; explain: boolean; unpack?: boolean; hold: (h: Held) => void }) {
  const { card, active, guessed } = useBeat();
  const terms = useTerms();
  const [state, setState] = useState<"idle" | "busy" | "failed" | "scheduled" | "noted">("idle");
  const [undoFailed, setUndoFailed] = useState(false);
  const [asked, setAsked] = useState(false); // the tap asked for his own words
  const [said, setSaid] = useState(false); // he sent them, or skipped with Continue
  const [undoOpen, setUndoOpen] = useState(true);
  useEffect(() => { const t = setTimeout(() => setUndoOpen(false), GUESS_UNDO_MS); return () => clearTimeout(t); }, []);
  const canGuess = answer.correct && !!guessed;
  const mark = async () => {
    if (!guessed || (state !== "idle" && state !== "failed")) return;
    setState("busy");
    const outcome = await guessed(answer, question);
    setState(outcome);
    if (outcome !== "failed" && check) setAsked(true);
  };
  const undo = async () => {
    if (!guessed || state !== "scheduled") return;
    setUndoFailed(false);
    setState("busy");
    const outcome = await guessed(answer, question, true);
    if (outcome === "failed") { setState("scheduled"); setUndoFailed(true); } else setState("idle");
  };
  useEffect(() => {
    if (!active || !canGuess || (state !== "idle" && state !== "failed")) return;
    const on = (e: KeyboardEvent) => { if (e.key === "g" && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.target as HTMLElement).closest("input,textarea")) { e.preventDefault(); mark(); } };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  });
  const showIdea = unpack && check && asked;
  const waiting = showIdea && !said;
  const holdRef = useLatest(hold);
  useEffect(() => { holdRef.current(waiting ? { run: () => setSaid(true) } : null); }, [waiting, holdRef]);
  useEffect(() => () => holdRef.current(null), [holdRef]);
  const counted = state === "scheduled" || state === "noted";
  const note = !counted ? "" : undoFailed ? "Couldn't save that. Try again." : state === "scheduled" ? "Counted as a guess. Back tomorrow." : "Noted for your tutor.";
  return (
    <>
      <div className="sr-only" role="status">{canGuess ? note : ""}</div>
      {canGuess && (counted ? (
        <div className="rise mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-fg-2">
          <span className={undoFailed ? "text-miss" : ""} aria-hidden="true">{note}</span>
          {state === "scheduled" && undoOpen && <button type="button" onClick={undo} className="press rounded-full px-3 py-1 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-strong)] hover:text-fg">Undo</button>}
        </div>
      ) : (
        <div className="rise mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-fg-3">
          <span className={state === "failed" ? "text-miss" : ""} role={state === "failed" ? "alert" : undefined}>{state === "failed" ? "Couldn't save that. Try again." : "Reasoned it out or guessed?"}</span>
          <button type="button" onClick={mark} disabled={state === "busy"} className="press rounded-full px-3 py-1 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-strong)] hover:text-fg">I guessed<kbd className="ml-1.5 max-[440px]:hidden">g</kbd></button>
        </div>
      ))}
      {(explain || asked) && (
        <OwnWords question={question} answer={answer.correct && check ? answer : undefined}
          onDone={(r) => { setSaid(true); if (r.scheduled) setState("scheduled"); }} />
      )}
      {showIdea && said && <Idea card={card} question={question} options={options} terms={terms} />}
    </>
  );
}

/** The idea, and the terms the question leaned on (longest match wins, as in TermText), the ones he flagged first. */
function Idea({ card, question, options, terms }: { card: BeatCtx["card"]; question: string; options: string[]; terms: ReturnType<typeof useTerms> }) {
  const text = [question, ...options].join(" \n ");
  const all = terms?.terms ?? [];
  const hits = [...text.matchAll(matcher(all) ?? /$^/g)].map((m) => lookup(all, m[1]!)).filter((t): t is NonNullable<typeof t> => !!t);
  const used = [...new Set(hits)].sort((a, b) => Number(terms!.unclear.has(b.term.toLowerCase())) - Number(terms!.unclear.has(a.term.toLowerCase()))).slice(0, 4);
  return (
    <div className="rise mt-6 border-t border-line pt-5">
      <p className="wrap-pretty text-[16px] leading-snug text-fg"><span className="mr-1.5 text-[12px] font-medium text-fg-3">The idea</span><TermText text={card.correct} /></p>
      {used.length > 0 && (
        <dl className="mt-4 space-y-3">
          {used.map((t) => (
            <div key={t.term}>
              <dt className="text-[14px] font-semibold">{t.term}</dt>
              <dd className="wrap-pretty text-[14.5px] leading-snug text-fg-2">{t.plain} <span className="text-fg-3">{t.example}</span></dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

// A term card: the term where a card uses it, its meaning among other terms' meanings, then the full gloss.
// The term itself is never underlined here, so its popover can't give the answer away.
function TermCheck({ props }: { props: TermCheckProps }) {
  const { card, ready, onAnswer, active, guessed } = useBeat();
  const order = useMemo(() => shuffle(props.options, `${card.id}:${new Date().toDateString()}`), [props.options, card.id]);
  const [picked, setPicked] = useState<number | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const answeredSync = useRef(false);
  useEffect(() => ready(picked !== null), [ready, picked]);
  const pick = (n: number) => {
    if (answeredSync.current) return;
    answeredSync.current = true;
    setPicked(n);
    const o = order[n]!;
    const a = { id: crypto.randomUUID(), optionIndex: o.from, correct: o.item.correct, misconception: null };
    setAnswer(a);
    onAnswer(a);
  };
  // Recall mode, when no other meaning exists to choose from: think of it, see it, then say whether you knew it.
  const recall = order.length === 0;
  const [shown, setShown] = useState(false);
  const rate = (knew: boolean) => {
    if (answeredSync.current) return;
    answeredSync.current = true;
    setPicked(knew ? 0 : 1);
    const a = { id: crypto.randomUUID(), optionIndex: knew ? 0 : 1, correct: knew, misconception: null };
    setAnswer(a);
    onAnswer(a);
  };
  useNumberKeys(recall ? (shown ? 2 : 0) : order.length, recall ? (n) => rate(n === 0) : pick, active && picked === null);
  useAction(picked !== null ? null : recall ? (shown ? { hint: "Did you know it?" } : { label: "Show the meaning", run: () => setShown(true) }) : { hint: "Pick an answer" });
  const correctAt = order.findIndex((o) => o.item.correct);
  const mark = (n: number): Mark => (picked === null ? "idle" : n === picked ? (n === correctAt ? "ok" : "miss") : n === correctAt ? "answer" : "dim");
  const right = picked !== null && (recall ? picked === 0 : picked === correctAt);
  const question = `What does “${props.term}” mean${props.sentence ? " here" : ""}?`;
  return (
    <section>
      <Kicker>Term</Kicker>
      {props.sentence && (
        <figure className="mb-6">
          <blockquote className="wrap-pretty text-[17px] leading-snug text-fg-2"><Spotlit text={props.sentence} term={props.term} aliases={props.aliases} /></blockquote>
          {props.from && <figcaption className="mt-1.5 text-[12.5px] text-fg-3">From “{props.from}”</figcaption>}
        </figure>
      )}
      <Headline>{question}</Headline>
      {!recall && (
        <div className="rows-end mt-7">
          {order.map((o, n) => (
            <Option key={o.from} mark={mark(n)} hint={String(n + 1)} onClick={() => pick(n)}
              why={picked !== null && n === picked && !o.item.correct && o.item.term ? `That's “${o.item.term}”.` : undefined}>{o.item.text}</Option>
          ))}
        </div>
      )}
      {recall && !shown && <p className="mt-4 text-[15px] text-fg-3">Say it to yourself first.</p>}
      {recall && shown && (
        <>
          <p className="rise wrap-pretty mt-6 text-[17px] leading-snug text-fg">{props.plain}</p>
          <div className="rows-end rise mt-5">
            {(["I knew it", "I didn't"] as const).map((label, n) => (
              <Option key={label} mark={picked === null ? "idle" : picked === n ? (n === 0 ? "ok" : "chosen") : "dim"} hint={String(n + 1)} onClick={() => rate(n === 0)}>{label}</Option>
            ))}
          </div>
        </>
      )}
      {picked !== null && (
        <dl className="rise mt-6 space-y-2.5">
          <TermLine label="For example">{props.example}</TermLine>
          {props.why && <TermLine label="Here">{props.why}</TermLine>}
          {props.contrast && <TermLine label="Not the same as">{props.contrast}</TermLine>}
        </dl>
      )}
      {right && answer && guessed && <AfterPick key={answer.id} answer={answer} question={question} options={[]} check explain={false} unpack={false} hold={noHold} />}
    </section>
  );
}

const noHold = () => {};

const TermLine = ({ label, children }: { label: string; children: string }) => (
  <div><dt className="inline text-[12px] font-medium text-fg-3">{label} </dt><dd className="wrap-pretty inline text-[14.5px] leading-snug text-fg-2"><TermText text={children} /></dd></div>
);

// The sentence with its term lit (by any spelling) and every other glossed term still explainable.
function Spotlit({ text, term, aliases }: { text: string; term: string; aliases?: string[] }) {
  const re = useMemo(() => matcher([{ term, aliases, plain: "", example: "" }]), [term, aliases]);
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(re ?? /$^/g)) {
    if (m.index! > last) parts.push(<TermText key={last} text={text.slice(last, m.index)} />);
    parts.push(<strong key={m.index! + 0.5} className="font-semibold text-fg">{m[0]}</strong>);
    last = m.index! + m[0].length;
  }
  if (last < text.length) parts.push(<TermText key={last} text={text.slice(last)} />);
  return <>“{parts}”</>;
}

// Two named cases. The belief (one answer for both) shows first when there is one. From 440px the cases then sit
// side by side, so he compares them instead of holding one in memory; below that a toggle flips between them and
// each value that differs slides in. Done once both cases have been seen.
type Side = "model" | "a" | "b";
const WIDE = "(min-width: 440px)";
function useWide() {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const m = matchMedia(WIDE);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}
// The view and the cases seen live here, so resizing across 440px keeps them.
type CompareView = { side: Side; seen: ReadonlySet<Side>; show: (s: Side) => void; showBoth: () => void };
function Compare({ props }: { props: P<"Compare"> }) {
  const wide = useWide();
  const { ready } = useBeat();
  const [side, setSide] = useState<Side>(props.model ? "model" : "a");
  const [seen, setSeen] = useState<ReadonlySet<Side>>(() => new Set([props.model ? "model" : "a"]));
  const show = (s: Side) => { setSide(s); setSeen((v) => (v.has(s) ? v : new Set(v).add(s))); };
  const showBoth = () => { setSide((s) => (s === "model" ? "a" : s)); setSeen((v) => (v.has("a") && v.has("b") ? v : new Set(v).add("a").add("b"))); };
  const done = seen.has("a") && seen.has("b");
  useEffect(() => ready(done), [ready, done]);
  const view = { side, seen, show, showBoth };
  return wide ? <CompareSideBySide props={props} view={view} /> : <CompareToggle props={props} view={view} />;
}

const compareTone = (r: P<"Compare">["rows"][number]) => (squash(r.a) === squash(r.b) ? "text-fg-3" : r.accent ? "font-medium text-accent" : "text-fg");

function CompareSideBySide({ props, view }: { props: P<"Compare">; view: CompareView }) {
  const real = view.side !== "model";
  const show = (r: boolean) => (r ? view.showBoth() : view.show("model"));
  // Side by side shows both cases at once, so any case view counts as seeing both.
  useEffect(() => { if (real) view.showBoth(); }, [real]); // eslint-disable-line react-hooks/exhaustive-deps -- view is a new object each render; only the side matters
  useAction(real ? null : { label: "See what happens", run: () => show(true) });
  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="drawing-title min-w-0 text-[13px] text-fg-3">{props.title}</div>
        {props.model && <ModelToggle real={real} set={show} />}
      </div>
      {!real && props.model ? <ModelRows props={props} /> : (
        <div role="table" aria-label={props.title} className="border-b border-line">
          <div role="row" className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)_minmax(0,1fr)] gap-x-4 pb-2">
            <span role="columnheader" />
            {(["a", "b"] as const).map((s) => (
              <span key={s} role="columnheader" className="min-w-0">
                <span className="wrap-balance block text-[14px] font-semibold leading-tight">{props[s].label}</span>
                {props[s].note && <span className="wrap-pretty mt-1 block text-[12.5px] leading-snug text-fg-3"><Inline text={props[s].note!} /></span>}
              </span>
            ))}
          </div>
          {props.rows.map((r, i) => (
            <div key={r.label} role="row" className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)_minmax(0,1fr)] gap-x-4 border-t border-line py-3">
              <span role="rowheader" className="pt-[2px] text-[13px] text-fg-3">{r.label}</span>
              {(["a", "b"] as const).map((s) => (
                <span key={s} role="cell" style={{ animationDelay: `${i * 40}ms` }} className={`swap wrap-pretty min-w-0 text-[15.5px] leading-snug ${compareTone(r)}`}><Inline text={r[s]} /></span>
              ))}
            </div>
          ))}
        </div>
      )}
      {real && props.caption && <p className="wrap-pretty rise mt-5 text-fg-2"><Inline text={props.caption} /></p>}
    </section>
  );
}

/** The belief: one answer for every row, the same in both cases. */
function ModelRows({ props }: { props: P<"Compare"> }) {
  const own = useOwnBelief();
  return (
    <>
      <p className="swap mt-3 min-h-[1.5em] text-[14px] text-fg-2">{modelName(own)}: <span className="font-semibold text-fg">“{props.model!.label}”</span></p>
      <dl className="mt-3 border-b border-line">
        {props.rows.map((r, i) => (
          <div key={r.label} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-4 border-t border-line py-3 max-[300px]:grid-cols-1 max-[300px]:gap-y-0.5">
            <dt className="pt-[2px] text-[13px] text-fg-3">{r.label}</dt>
            <dd style={{ animationDelay: `${i * 40}ms` }} className="swap wrap-pretty text-[16px] leading-snug text-fg-2"><Inline text={props.model!.rows[i]!} /></dd>
          </div>
        ))}
      </dl>
      <p className="mt-5 text-fg-2"><Drawn /></p>
    </>
  );
}

function CompareToggle({ props, view }: { props: P<"Compare">; view: CompareView }) {
  const { active } = useBeat();
  const own = useOwnBelief();
  const sides: Side[] = props.model ? ["model", "a", "b"] : ["a", "b"];
  const { side, seen, show } = view;
  const done = seen.has("a") && seen.has("b");
  const next: Side = side === "a" ? "b" : "a";
  useAction(done ? null : side === "model" ? { label: "See what happens", run: () => show("a") } : { label: "See the other case", run: () => show(next) });
  useEffect(() => {
    if (!active) return;
    const on = (e: KeyboardEvent) => { if (e.key === "m" && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey) show(next); };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  });
  const label = (s: Side) => (s === "model" ? modelName(own) : props[s].label);
  const note = side === "model" ? undefined : props[side].note;
  const tabs = useRef<HTMLDivElement>(null);
  const keys = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const n = sides[(sides.indexOf(side) + d + sides.length) % sides.length]!;
    show(n);
    tabs.current?.querySelectorAll<HTMLElement>('[role="tab"]')[sides.indexOf(n)]?.focus();
  };
  return (
    <section>
      <div className="drawing-title mb-4 text-[13px] text-fg-3">{props.title}</div>
      <div ref={tabs} role="tablist" aria-label="Cases" onKeyDown={keys}
        className={`grid gap-[3px] rounded-[16px] bg-raised p-[3px] text-[13px] max-[300px]:grid-cols-1 ${sides.length === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
        {sides.map((s) => (
          <button key={s} type="button" role="tab" aria-selected={side === s} tabIndex={side === s ? 0 : -1} onClick={() => show(s)}
            className={`press wrap-balance min-w-0 rounded-[13px] px-2.5 py-1.5 leading-tight transition-colors duration-200 ${side === s ? "bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.3)]" : "text-fg-3 hover:text-fg-2"}`}>{label(s)}</button>
        ))}
      </div>
      <div role="tabpanel" aria-label={label(side)}>
        {side === "model" ? <ModelRows props={props} /> : (
          <>
            <p key={`note-${side}`} className="swap mt-3 min-h-[1.5em] text-[14px] text-fg-3">{note && <Inline text={note} />}</p>
            <dl className="mt-3 border-b border-line">
              {props.rows.map((r, i) => (
                <div key={r.label} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-4 border-t border-line py-3 max-[300px]:grid-cols-1 max-[300px]:gap-y-0.5">
                  <dt className="pt-[2px] text-[13px] text-fg-3">{r.label}</dt>
                  <dd key={squash(r.a) === squash(r.b) ? "same" : side} style={{ animationDelay: `${i * 40}ms` }}
                    className={`swap wrap-pretty text-[16px] leading-snug ${compareTone(r)}`}><Inline text={r[side]} /></dd>
                </div>
              ))}
            </dl>
            {/* The caption names the difference; on a narrow pane it stays under each case so neither has to be remembered. */}
            {props.caption && <p className="wrap-pretty mt-5 text-fg-2"><Inline text={props.caption} /></p>}
          </>
        )}
      </div>
    </section>
  );
}

/** Screens that only derived cards use; they are not in the catalog, so no card file can name them. */
export const derived: Record<string, FC<{ props: any }>> = { TermCheck, Method: MethodBeat, RunCheck };

export const beats: { [K in keyof C]?: FC<{ props: P<K> }> } = { Claim, Split, Flow, Guess, Scrubber, Steps, Order, Reframe, Code, Choice, Plot, Matrix, Delta, Compare, Scene, Loop, Dots, Trace, Interactive };

function CountUp({ to, format }: { to: number; format?: Format }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return setV(to);
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 700);
      setV(to * (1 - (1 - k) ** 3));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to]);
  return <>{fmt(v, format)}</>;
}

// Fades whichever edge of a sideways scroller hides more, so content cut off on either side reads as "scroll for more".
const FADES = ["", "[mask-image:linear-gradient(to_right,transparent,#000_28px)]", "[mask-image:linear-gradient(to_right,#000_calc(100%-28px),transparent)]", "[mask-image:linear-gradient(to_right,transparent,#000_28px,#000_calc(100%-28px),transparent)]"];
export function useEdgeFade<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [edges, setEdges] = useState(0); // 1: more on the left, 2: more on the right
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setEdges((el.scrollLeft > 1 ? 1 : 0) | (el.scrollLeft + el.clientWidth < el.scrollWidth - 1 ? 2 : 0));
    const ro = new ResizeObserver(check);
    const watch = () => { ro.disconnect(); ro.observe(el); for (const c of el.children) ro.observe(c); check(); };
    watch();
    const mo = new MutationObserver(watch);
    mo.observe(el, { childList: true });
    el.addEventListener("scroll", check, { passive: true });
    return () => { ro.disconnect(); mo.disconnect(); el.removeEventListener("scroll", check); };
  }, []);
  // The scroller or a control in it, once focused, stays fully visible.
  return [ref, edges ? `${FADES[edges]} has-[:focus-visible]:[mask-image:none] focus-visible:[mask-image:none]` : ""] as const;
}

// Scrolls sideways when the pane is narrower than the drawing.
// contain: keep a sideways swipe that reaches the edge from scrolling the page or a carousel around it.
export function HScroll({ children, center, contain, className = "" }: { children: ReactNode; center?: number; contain?: boolean; className?: string }) {
  const [ref, fade] = useEdgeFade<HTMLDivElement>();
  // center: where the node that matters sits, as a fraction of the width; scroll it into the middle.
  useEffect(() => {
    const el = ref.current;
    if (!el || center === undefined || el.scrollWidth <= el.clientWidth) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: center * el.scrollWidth - el.clientWidth / 2, behavior: reduce ? "auto" : "smooth" });
  }, [center]); // eslint-disable-line react-hooks/exhaustive-deps -- ref is stable
  return (
    <div ref={ref} className={`bleed overflow-x-auto ${contain ? "overscroll-x-contain" : ""} ${fade} ${className}`}>
      {children}
    </div>
  );
}

function EdgeLabel({ spot, value, label, tone }: { spot: Spot; value?: string; label: string; tone?: "miss" }) {
  const words = tone === "miss" ? "fill-miss" : "fill-fg-3";
  return (
    <text x={spot.x} y={spot.y} textAnchor={spot.anchor} className="text-[11px]" paintOrder="stroke" stroke="var(--canvas)" strokeWidth={4} strokeLinejoin="round">
      {spot.lines.length === 1
        ? <>{value && <><tspan className="fill-fg-2">{value}</tspan>{" "}</>}<tspan className={words}>{label}</tspan></>
        : spot.lines.map((l, i) => <tspan key={i} x={spot.x} dy={i ? GAP : 0} className={value && i === 0 ? "fill-fg-2" : words}>{l}</tspan>)}
    </text>
  );
}

// Never drawn below 85% of natural size, so 11-unit labels stay above 9px and a 4-column map (500 wide) fits a 440px pane; narrower panes scroll sideways.
const MIN_SCALE = 0.85;

// A drawing wider than the text column first grows into the page gutters, centered, and scrolls only past them.
const spill = (min: number) => ({ width: `max(100%, ${min}px)`, marginInline: `max(calc(-1 * var(--gutter)), calc((100% - max(100%, ${min}px)) / 2))` });

// The layout reserves room it may not use (a single row of nodes, labels on one side) and labels can sit
// outside it. Crop the canvas to what was drawn, plus room for the widest stroke, so nothing floats or clips.
function useCrop(layout: { w: number; h: number }) {
  const ref = useRef<SVGSVGElement>(null);
  const [box, setBox] = useState({ y: 0, h: layout.h });
  useLayoutEffect(() => {
    const b = ref.current?.getBBox();
    if (b && b.height > 0) setBox({ y: b.y - 16, h: b.height + 32 });
  }, [layout]);
  return { ref, ...box };
}

// Left-to-right layers by longest path from a source; nodes in a layer spread vertically.
// Nodes widen when there are few layers, so labels fit.
const NODE_H = 48;
type Anchor = "start" | "middle" | "end";
type Pt = [number, number];
type Routed = { lx: number; ly: number; anchor: Anchor; x1: number; y1: number; x2: number; y2: number; skip: boolean; curve: [Pt, Pt, Pt, Pt] };
type Spot = { x: number; y: number; anchor: Anchor; lines: string[] };
const LINE = 11, GAP = 12, HALO = 2; // GAP: baseline to baseline; HALO: half the 4-unit outline behind each label

// Widths are measured in the page's own font at 11px, the size labels and notes are drawn at (in canvas units).
let ruler: CanvasRenderingContext2D | null | undefined;
function textWidth(text: string, weight = 400) {
  if (ruler === undefined) ruler = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!ruler) return text.length * (weight > 400 ? 7.4 : 6.6);
  ruler.font = `${weight} 11px ${getComputedStyle(document.body).fontFamily}`;
  return ruler.measureText(text).width;
}

const bezier = ([a, b, c, d]: [Pt, Pt, Pt, Pt], t: number): Pt => {
  const u = 1 - t;
  return [u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * d[0], u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * d[1]];
};

// A label as one line, or as two: the value over the words, else the words split at the space nearest the middle.
function wrapped(value: string | undefined, label: string): string[] {
  if (value) return [value, label];
  const spaces = [...label.matchAll(/ /g)].map((m) => m.index!);
  if (!spaces.length) return [label];
  const at = spaces.reduce((a, b) => (Math.abs(b - label.length / 2) < Math.abs(a - label.length / 2) ? b : a));
  return [label.slice(0, at), label.slice(at + 1)];
}

// Each edge label takes the first spot that touches no node, no other label and no other edge's line:
// above its line near either end, then below, then (thin lines only) centered on its own line, on one line and
// then wrapped onto two, then clear of both nodes, then one or two lines further out.
// Labels stay on the canvas. With no clear spot, the one with the least overlap wins.
type Box = { l: number; r: number; t: number; b: number };
function placeLabels(layout: { w: number; nodeW: number; nodes: { x: number; y: number }[] }, edges: (Routed & { value?: string; label: string; lift: number })[]): Spot[] {
  const taken: Box[] = layout.nodes.map((n) => ({ l: n.x - 2, r: n.x + layout.nodeW + 2, t: n.y - 2, b: n.y + NODE_H + 2 }));
  // Every edge's line as a chain of small boxes as thick as its stroke; a label may sit on its own line, not on another.
  const lines = edges.map((e) => Array.from({ length: 25 }, (_, i) => bezier(e.curve, i / 24)).map(([x, y]) => ({ l: x - 2, r: x + 2, t: y - e.lift, b: y + e.lift })));
  const box = (s: Omit<Spot, "x"> & { x: number }) => {
    const width = Math.max(...s.lines.map((l) => textWidth(l))) + 2 * HALO;
    const left0 = s.anchor === "start" ? s.x : s.anchor === "end" ? s.x - width : s.x - width / 2;
    const left = Math.min(Math.max(left0, 4), layout.w - 4 - width);
    const spot = { ...s, x: s.x + (left - left0) + (s.anchor === "start" ? HALO : s.anchor === "end" ? -HALO : 0) };
    return { spot, l: left, r: left + width, t: s.y - LINE + 1 - HALO, b: s.y + (s.lines.length - 1) * GAP + 3 + HALO };
  };
  const area = (a: Box, o: Box) => Math.max(0, Math.min(a.r, o.r) - Math.max(a.l, o.l)) * Math.max(0, Math.min(a.b, o.b) - Math.max(a.t, o.t));
  return edges.map((e, i) => {
    const others = lines.filter((_, j) => j !== i).flat();
    const overlap = (a: Box) => taken.reduce((sum, o) => sum + area(a, o), 0) + others.reduce((sum, o) => sum + area(a, o), 0);
    const one = [[e.value, e.label].filter(Boolean).join(" ")], two = wrapped(e.value, e.label);
    const [mx, my] = bezier(e.curve, 0.5);
    const near: Omit<Spot, "lines">[] = e.skip ? [{ x: e.lx, y: e.ly, anchor: "middle" }]
      : [{ x: e.lx, y: e.ly, anchor: e.anchor }, e.anchor === "end" ? { x: e.x1 + 4, y: e.y1, anchor: "start" } : { x: e.x2 - 4, y: e.y2, anchor: "end" }];
    const above = near.map((s) => ({ ...s, y: s.y - e.lift - 4, lines: one }));
    const onLine = [{ x: mx, y: my + 4, anchor: "middle" as const, lines: one }, ...(two.length > 1 ? [{ x: mx, y: my - 2, anchor: "middle" as const, lines: two }] : [])];
    const below = near.map((s) => ({ ...s, y: s.y + e.lift + LINE, lines: one }));
    const clear = [{ x: mx, y: Math.min(e.y1, e.y2) - NODE_H / 2 - 4, anchor: "middle" as const, lines: one }, { x: mx, y: Math.max(e.y1, e.y2) + NODE_H / 2 + LINE, anchor: "middle" as const, lines: one }];
    const step = LINE + 2 * HALO;
    const further = [1, 2].flatMap((k) => [...above.map((s) => ({ ...s, y: s.y - k * step })), ...below.map((s) => ({ ...s, y: s.y + k * step }))]);
    // The outline masks a thin line under a label, not a thick band; on-line spots are for thin lines only.
    const tries = [...above, ...below, ...(e.lift <= 4 ? onLine : []), ...clear, ...further].map(box);
    const best = tries.find((t) => overlap(t) === 0) ?? tries.reduce((a, b) => (overlap(b) < overlap(a) ? b : a));
    taken.push(best);
    return best.spot;
  });
}

type FNode = { id: string; label: string; note?: string };
type FEdge = { from: string; to: string; value: number; label: string };
type MEdge = { from: string; to: string; label: string; holds?: boolean };
function layoutFlow(nodes: FNode[], edges: FEdge[], modelEdges: MEdge[]) {
  const depth = new Map<string, number>();
  const d = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    const ins = edges.filter((e) => e.to === id);
    const v = ins.length ? Math.max(...ins.map((e) => d(e.from) + 1)) : 0;
    depth.set(id, v);
    return v;
  };
  nodes.forEach((n) => d(n.id));
  const layers = Math.max(...depth.values()) + 1;
  const per = new Map<number, FNode[]>();
  nodes.forEach((n) => per.set(depth.get(n.id)!, [...(per.get(depth.get(n.id)!) ?? []), n]));
  const tallest = Math.max(...[...per.values()].map((l) => l.length));
  // Edges need room for their labels, so the canvas widens with columns and scales to the pane.
  // Nodes are as wide as their widest label or note needs, and never narrower than the default for their column count.
  const widest = Math.max(...nodes.map((n) => Math.max(textWidth(n.label, 600), n.note ? textWidth(n.note) : 0)));
  const nodeW = Math.max(layers >= 4 ? 76 : 96, Math.ceil(widest) + 12);
  // Labels find their own clear spot (placeLabels), so dense maps can run their columns closer together.
  const edgeLen = layers >= 4 ? 48 : 80;
  const w = Math.max(360, layers * nodeW + (layers - 1) * edgeLen + 16);
  const h = Math.max(200, tallest * 88 + 24) + (edges.some((e) => Math.abs(depth.get(e.to)! - depth.get(e.from)!) > 1) ? NODE_H : 0);
  const gap = layers > 1 ? (w - 16 - nodeW) / (layers - 1) : 0;
  const pos = new Map<string, { x: number; y: number }>();
  per.forEach((list, layer) =>
    list.forEach((n, i) => pos.set(n.id, { x: 8 + layer * gap, y: (h / (list.length + 1)) * (i + 1) - NODE_H / 2 })),
  );
  const incoming = (id: string) => edges.filter((e) => e.to === id).length;
  const route = <E extends MEdge>(e: E) => {
    const a = pos.get(e.from)!, b = pos.get(e.to)!;
    const fwd = b.x >= a.x;
    const x1 = fwd ? a.x + nodeW : a.x, y1 = a.y + NODE_H / 2, x2 = fwd ? b.x : b.x + nodeW, y2 = b.y + NODE_H / 2, mx = (x1 + x2) / 2;
    const skip = Math.abs(depth.get(e.to)! - depth.get(e.from)!) > 1;
    // An edge that skips a column arcs over the nodes between.
    const lift = skip ? Math.min(y1, y2) - NODE_H : 0;
    const d = skip ? `M${x1} ${y1} C ${x1 + 40} ${lift}, ${x2 - 40} ${lift}, ${x2} ${y2}` : `M${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
    // Labels sit just before the target, which spreads fan-outs apart; on a fan-in they sit after the source instead.
    const nearSource = incoming(e.to) > 1 && fwd && !skip;
    const lx = skip ? mx : nearSource ? x1 + 4 : x2 - 4;
    const ly = skip ? lift + NODE_H * 0.25 : nearSource ? y1 : y2;
    const curve: [Pt, Pt, Pt, Pt] = skip ? [[x1, y1], [x1 + 40, lift], [x2 - 40, lift], [x2, y2]] : [[x1, y1], [mx, y1], [mx, y2], [x2, y2]];
    return { ...e, d, lx, ly, anchor: (skip ? "middle" : nearSource ? "start" : "end") as Anchor, x1, y1, x2, y2, skip, curve };
  };
  return { w, h, nodeW, nodes: nodes.map((n) => ({ ...n, ...pos.get(n.id)! })), edges: edges.map(route), modelEdges: modelEdges.map(route) };
}
