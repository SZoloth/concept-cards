import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FC, type ReactNode } from "react";
import type { z } from "zod";
import type { components } from "../src/catalog.ts";
import { compile, GUESS_START, guessScale, guessClose } from "../src/expr.ts";
import { fmt, type Format } from "../src/format.ts";
import { Inline } from "./inline.tsx";
import { shuffle, useAction, useBeat, useReadyNow } from "./beat.ts";
import { Delta, Dots, Loop, Matrix, Plot, Scene, Trace } from "./primitives.tsx";

type C = typeof components;
type P<K extends keyof C> = z.infer<C[K]["props"]>;

export const Headline = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <h2 className={`wrap-balance text-head font-semibold leading-[1.15] tracking-[-0.03em] ${className}`}>{children}</h2>
);
export const Kicker = ({ children }: { children: ReactNode }) => <div className="mb-3 min-w-0 text-[13px] text-fg-3">{children}</div>;
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function ModelToggle({ real, set }: { real: boolean; set: (r: boolean) => void }) {
  const { active } = useBeat();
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
      {(["Your model", "What happens"] as const).map((t, i) => (
        <button key={t} type="button" role="tab" aria-selected={real === (i === 1)} onClick={() => set(i === 1)}
          className={`relative whitespace-nowrap rounded-full px-3 py-1 leading-tight transition-colors [overflow-wrap:normal] max-[300px]:flex-1 max-[300px]:whitespace-normal max-[300px]:px-1.5 ${real === (i === 1) ? "text-fg max-[300px]:bg-surface" : "text-fg-3 hover:text-fg-2"}`}>{t}</button>
      ))}
    </div>
  );
}

export function Slider({ p, x, set, autoFocus }: { p: { label: string; min: number; max: number; step: number; format?: Format }; x: number; set: (x: number) => void; autoFocus?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const { active } = useBeat();
  useEffect(() => { if (active && autoFocus) ref.current?.focus({ preventScroll: true }); }, [active, autoFocus]);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={`param-${p.label}`} className="min-w-0 text-[13px] text-fg-3">{p.label}</label>
        <span className="tnum shrink-0 text-[15px] font-semibold">{fmt(x, p.format)}</span>
      </div>
      <input ref={ref} id={`param-${p.label}`} type="range" min={p.min} max={p.max} step={p.step} value={x} onChange={(e) => set(+e.target.value)}
        style={{ ["--fill" as string]: `${((x - p.min) / (p.max - p.min)) * 100}%` }} />
    </div>
  );
}

type Mark = "idle" | "ok" | "miss" | "answer" | "dim";
function Option({ mark, hint, onClick, why, children }: { mark: Mark; hint: string; onClick: () => void; why?: string; children: string }) {
  const tone: Record<Mark, string> = {
    idle: "text-fg hover:bg-surface",
    ok: "text-ok bg-ok-soft",
    miss: "text-miss bg-miss-soft nope",
    answer: "text-ok",
    dim: "text-fg-3",
  };
  const glyph = mark === "ok" || mark === "answer" ? "✓" : mark === "miss" ? "✕" : hint;
  return (
    <button type="button" disabled={mark !== "idle"} onClick={onClick}
      className={`press bleed flex w-full items-start gap-3 border-t border-line py-3.5 text-left disabled:cursor-default ${tone[mark]}`}>
      <span className={`mt-[3px] w-4 shrink-0 text-center font-mono text-[12px] ${mark === "idle" || mark === "dim" ? "text-fg-3" : ""}`}>{glyph}</span>
      <span className="min-w-0">
        <span className="wrap-pretty block text-[16px] leading-snug"><Inline text={children} /></span>
        {why && <span className="rise mt-1.5 block text-[14px] leading-snug text-fg-2"><Inline text={why} /></span>}
      </span>
    </button>
  );
}

// Number keys answer the beat on screen; callers pass enabled only for the active beat.
function useNumberKeys(count: number, pick: (n: number) => void, enabled: boolean) {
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
  return (
    <section className="flex min-h-[min(62dvh,560px)] flex-col justify-center">
      <Kicker>You said</Kicker>
      <h1 className="wrap-balance text-quote font-semibold leading-[1.12] tracking-[-0.035em]">“{props.quote}”</h1>
      {props.setup && <p className="wrap-pretty mt-6 text-[16px] text-fg-2"><Inline text={props.setup} /></p>}
    </section>
  );
}

function Split({ props }: { props: P<"Split"> }) {
  const { ready } = useBeat();
  const [x, setX] = useState(props.param?.initial ?? 0);
  const [real, setReal] = useState(!props.model);
  const [pick, setPick] = useState<number | null>(null);
  const fns = useMemo(() => props.parts.map((p) => compile(p.expr)), [props.parts]);
  const totals = useMemo(() => (props.totals ?? []).map((t) => ({ ...t, f: compile(t.expr) })), [props.totals]);
  const values = fns.map((f) => Math.max(0, f(x)));
  const peak = Math.max(...values) || 1;
  const answered = !props.ask || pick === props.ask.answer;
  useEffect(() => ready(answered && real), [ready, answered, real]);
  let through = 0;
  const tones = props.parts.map((p) => (p.role === "through" ? PART_TONE.through[through++ % 3] : PART_TONE[p.role][0]));
  const asking = !!props.ask && real && pick !== props.ask.answer;
  useAction(!real ? { label: "See what happens", run: () => setReal(true) } : asking ? { hint: "Tap a column" } : null);
  const modelValue = props.model ? (props.model.value ?? values[props.model.part]!) : 0;
  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-x-3 [&>*]:mb-4">
        <div className="min-w-0 flex-1 basis-[min(100%,12rem)] text-[13px] text-fg-3">{props.title}</div>
        {props.model && <div className="max-[300px]:w-full"><ModelToggle real={real} set={(r) => { setReal(r); setPick(null); }} /></div>}
      </div>
      <div className="relative flex h-[clamp(150px,42vw,250px)] w-full items-end gap-[3px]">
        {!real && props.model && (
          <span className="rise pointer-events-none absolute inset-x-0 top-0 z-[1] text-center text-[13px] text-fg-2">
            In your head: <span className="font-semibold text-fg">“{props.model.label}”</span> <span className="tnum font-semibold text-fg">{fmt(modelValue, props.format)}</span>
          </span>
        )}
        {props.parts.map((p, i) => {
          const belief = !real && i === props.model?.part;
          const show = real || belief;
          const empty = belief && props.model!.value === 0;
          const h = real ? (values[i]! > 0 ? Math.max(2, (values[i]! / peak) * 100) : 0) : belief ? 72 : 0;
          return (
            <button key={i} type="button" aria-label={`${p.label}, ${fmt(values[i]!, props.format)}`} disabled={!asking}
              onClick={() => setPick(i)}
              style={{ flexGrow: show ? 1 : 0.0001, height: `${h}%` }}
              className={`min-w-0 basis-0 rounded-t-[10px] rounded-b-[3px] transition-[flex-grow,height,background-color] duration-500 ease-[var(--ease-drawer)] motion-reduce:transition-none ${empty ? "border border-dashed border-line-strong bg-transparent" : belief ? "bg-fg/30" : tones[i]} ${p.role === "kept" && real ? "shadow-[0_0_48px_-12px_var(--accent)]" : ""} ${pick === i ? (i === props.ask?.answer ? "ring-2 ring-ok" : "nope ring-2 ring-miss") : ""} enabled:cursor-pointer enabled:hover:brightness-125`} />
          );
        })}
      </div>
      <div className="mt-4 grid gap-x-4 gap-y-2.5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 96px), 1fr))" }}>
        {props.parts.map((p, i) => {
          const isModel = !real && i === props.model?.part;
          return (
            <button key={i} type="button" disabled={!asking} onClick={() => setPick(i)}
              className={`-m-1.5 rounded-lg p-1.5 text-left transition-opacity duration-300 enabled:cursor-pointer enabled:hover:bg-surface ${!real && !isModel ? "opacity-40" : ""} ${pick === i ? (i === props.ask?.answer ? "ring-1 ring-ok" : "ring-1 ring-miss") : ""}`}>
              <span className={`flex items-center gap-1.5 text-[12.5px] ${p.role === "kept" && real ? "text-accent" : "text-fg-3"}`}><span className={`size-2 shrink-0 rounded-[3px] ${tones[i]}`} /><span className="min-w-0 [overflow-wrap:anywhere]">{isModel ? `“${props.model!.label}”` : p.label}</span></span>
              <span className={`tnum mt-0.5 block text-[16px] font-semibold ${p.role === "kept" && real ? "text-accent" : ""}`}>{fmt(isModel ? modelValue : values[i]!, props.format)}</span>
            </button>
          );
        })}
      </div>
      {props.param && <div className="mt-7"><Slider p={props.param} x={x} set={setX} autoFocus={real} /></div>}
      {totals.length > 0 && real && (
        <div className="rise mt-6 flex flex-wrap gap-x-8 gap-y-3 border-t border-line pt-5">
          {totals.map((t) => (
            <div key={t.label}>
              <div className="text-[12.5px] text-fg-3">{t.label}</div>
              <div className={`tnum text-stat font-semibold leading-tight tracking-[-0.035em] ${t.accent ? "text-accent" : ""}`}>{fmt(t.f(x), props.format)}</div>
            </div>
          ))}
        </div>
      )}
      {props.ask && real && (
        <div className="mt-7">
          <p className="text-[16px] font-medium">{props.ask.question} <span className="font-normal text-fg-3">Tap a column.</span></p>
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
      <div className="flex flex-wrap items-center justify-between gap-x-3 [&>*]:mb-4">
        <div className="min-w-0 flex-1 basis-[min(100%,12rem)] text-[13px] text-fg-3">{props.title}</div>
        {props.model && <div className="max-[300px]:w-full"><ModelToggle real={real} set={setReal} /></div>}
      </div>
      <HScroll center={(() => { const n = layout.nodes.find((x) => x.id === focus); return n ? (n.x + layout.nodeW / 2) / layout.w : undefined; })()}>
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
      {props.model && !real && <p className="mt-5 text-fg-2">This is the picture in your head.</p>}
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
      <div className="flex flex-col gap-6">
        {rows.map((r) => {
          const v = r.f(x);
          return (
            <div key={r.label}>
              <div className={`tnum text-stat font-semibold leading-none tracking-[-0.035em] ${r.accent ? "text-accent" : ""}`}>{fmt(v, props.format)}</div>
              <div className="mt-1.5 text-[13.5px] text-fg-3">{r.label}</div>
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
      <ol className="mt-7 border-b border-line">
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
  const { card, ready, onAnswer, active } = useBeat();
  const order = useMemo(() => shuffle(props.options, `${card.id}:${props.question}:${new Date().toDateString()}`), [props.options, props.question, card.id]);
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => ready(picked !== null), [ready, picked]);
  const explanationEnd = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (picked === null) return;
    requestAnimationFrame(() => explanationEnd.current?.scrollIntoView({ block: "nearest", behavior: reduceMotion() ? "auto" : "smooth" }));
  }, [picked]);
  const correctAt = order.findIndex((o) => o.item.correct);
  const statements = new Map(card.misconceptions.map((m) => [m.id, m.statement]));
  const answeredSync = useRef(false);
  const pick = (n: number) => {
    if (answeredSync.current) return;
    answeredSync.current = true;
    setPicked(n);
    const o = order[n]!;
    if (props.role === "check") onAnswer({ optionIndex: o.from, correct: o.item.correct, misconception: o.item.correct ? null : (o.item.misconception ?? null) });
  };
  useNumberKeys(order.length, pick, active && picked === null);
  useAction(picked === null ? { hint: "Pick an answer" } : null);
  const chosen = picked === null ? null : order[picked]!.item;
  const mark = (n: number): Mark => (picked === null ? "idle" : n === picked ? (n === correctAt ? "ok" : "miss") : n === correctAt ? "answer" : "dim");
  return (
    <section>
      <Kicker>{props.role === "check" ? "Check yourself" : "Predict"}</Kicker>
      <Headline><Inline text={props.question} /></Headline>
      <div className="mt-7 border-b border-line">
        {order.map((o, n) => (
          <Option key={o.from} mark={mark(n)} hint={String(n + 1)} onClick={() => pick(n)} why={picked !== null && (n === picked || n === correctAt) ? o.item.why : undefined}>{o.item.text}</Option>
        ))}
      </div>
      {chosen && !chosen.correct && chosen.misconception && statements.get(chosen.misconception) && (
        <p className="rise wrap-pretty mt-5 text-[14px] text-fg-2">
          That pick comes from believing: <span className="text-fg"><Inline text={statements.get(chosen.misconception)!} /></span>
        </p>
      )}
      <div ref={explanationEnd} className="scroll-mb-32" aria-hidden />
    </section>
  );
}

export const beats: { [K in keyof C]?: FC<{ props: P<K> }> } = { Claim, Split, Flow, Guess, Scrubber, Steps, Order, Reframe, Code, Choice, Plot, Matrix, Delta, Scene, Loop, Dots, Trace };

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

// Scrolls sideways when the pane is narrower than the diagram; fades the right edge while more is hidden there.
function HScroll({ children, center }: { children: ReactNode; center?: number }) {
  const [more, setMore] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // center: where the node that matters sits, as a fraction of the width; scroll it into the middle.
  useEffect(() => {
    const el = ref.current;
    if (!el || center === undefined || el.scrollWidth <= el.clientWidth) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: center * el.scrollWidth - el.clientWidth / 2, behavior: reduce ? "auto" : "smooth" });
  }, [center]);
  useEffect(() => {
    const el = ref.current!;
    const check = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    el.addEventListener("scroll", check, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener("scroll", check); };
  }, []);
  return (
    <div ref={ref} className={`bleed overflow-x-auto overscroll-x-contain ${more ? "[mask-image:linear-gradient(to_right,#000_calc(100%-28px),transparent)]" : ""}`}>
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
