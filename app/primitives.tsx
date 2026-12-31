import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { z } from "zod";
import type { components } from "../src/catalog.ts";
import { compile, plotXs } from "../src/expr.ts";
import { fmt } from "../src/format.ts";
import { Inline } from "./inline.tsx";
import { useAction, useBeat, useReadyNow } from "./beat.ts";
import { Drawn, Header, Headline, HScroll, Kicker, Slider } from "./registry.tsx";
import { Column, ColumnLabel, columnsFit, Lost, Row, useWidth } from "./bars.tsx";
import { estimate, layoutLoop, type Measure } from "./loop.ts";

type C = typeof components;
type P<K extends keyof C> = z.infer<C[K]["props"]>;

const TONE = { fg: "var(--fg)", muted: "var(--fg-3)", accent: "var(--accent)", ok: "var(--right)", miss: "var(--wrong)" } as const;

function useBelief(has: boolean) {
  const { ready } = useBeat();
  const [real, setReal] = useState(!has);
  useEffect(() => ready(real), [ready, real]);
  useAction(!real ? { label: "See what happens", run: () => setReal(true) } : null);
  return [real, setReal] as const;
}

const Caption = ({ text, show = true }: { text?: string; show?: boolean }) => (text && show ? <p className="wrap-pretty rise mt-5 text-fg-2"><Inline text={text} /></p> : null);

// Axis labels sit in HTML under the drawing, so they stay readable however small the pane scales it.
const W = 320, H = 176, PAD = { l: 8, r: 8, t: 14, b: 8 };

export function Plot({ props }: { props: P<"Plot"> }) {
  const [real, setReal] = useBelief(!!props.model);
  const [k, setK] = useState(props.param?.initial ?? 0);
  const [cx, setCx] = useState(props.x.max);
  const fns = useMemo(() => props.lines.map((l) => compile(l.expr)), [props.lines]);
  const belief = useMemo(() => (props.model ? compile(props.model.expr) : null), [props.model]);
  const xs = useMemo(() => plotXs(props.x.min, props.x.max), [props.x]);
  const all = [...fns, ...(belief ? [belief] : [])].flatMap((f) => xs.map((x) => f(x, k))).filter(Number.isFinite);
  const lo = Math.min(0, ...all);
  const hi = Math.max(0, ...all) === lo ? lo + 1 : Math.max(0, ...all);
  const sx = (x: number) => PAD.l + ((x - props.x.min) / (props.x.max - props.x.min)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => H - PAD.b - ((y - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
  const path = (f: (x: number, k: number) => number) => {
    let d = "", pen = false;
    for (const x of xs) {
      const y = f(x, k);
      if (!Number.isFinite(y)) { pen = false; continue; }
      d += `${pen ? "L" : "M"}${sx(x).toFixed(1)} ${sy(y).toFixed(1)}`;
      pen = true;
    }
    return d;
  };
  const svg = useRef<SVGSVGElement>(null);
  const track = (clientX: number) => {
    const r = svg.current!.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, ((clientX - r.left) / r.width * W - PAD.l) / (W - PAD.l - PAD.r)));
    setCx(props.x.min + t * (props.x.max - props.x.min));
  };
  const shown = props.lines.map((l, i) => ({ ...l, f: fns[i]! })).filter(() => real);
  const readout = [...shown.map((l) => ({ label: l.label, v: l.f(cx, k), tone: l.accent ? "text-accent" : "text-fg" })), ...(belief ? [{ label: props.model!.label, v: belief(cx, k), tone: "text-fg-3" }] : [])];
  return (
    <section>
      <Header title={props.title} real={real} set={setReal} belief={!!props.model} />
      <div className="mb-2 flex flex-wrap gap-x-6 gap-y-1">
        {readout.map((r) => (
          <div key={r.label} className="min-w-0">
            <div className={`tnum text-num font-semibold leading-tight tracking-[-0.02em] ${r.tone}`}>{Number.isFinite(r.v) ? fmt(r.v, props.format) : "—"}</div>
            <div className="truncate text-[12.5px] text-fg-3 [overflow-wrap:normal]">{r.label}</div>
          </div>
        ))}
      </div>
      <div className="max-w-(--plot-w)">
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} className="block w-full touch-none select-none rounded-lg" tabIndex={0} role="slider"
        aria-label={`${props.title}: ${props.x.label}`} aria-valuemin={props.x.min} aria-valuemax={props.x.max} aria-valuenow={cx}
        aria-valuetext={`${props.x.label} ${fmt(cx, props.x.format)}: ${readout.map((r) => `${r.label} ${Number.isFinite(r.v) ? fmt(r.v, props.format) : "undefined"}`).join(", ")}`}
        onKeyDown={(e) => {
          const step = (props.x.max - props.x.min) / 48;
          const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? step : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -step : 0;
          if (!d) return;
          e.preventDefault();
          setCx((c) => Math.min(props.x.max, Math.max(props.x.min, c + d)));
        }}
        onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); track(e.clientX); }} onPointerMove={(e) => (e.buttons || e.pointerType === "mouse") && track(e.clientX)}>
        <line x1={PAD.l} x2={W - PAD.r} y1={sy(0)} y2={sy(0)} stroke="var(--line-strong)" />
        {belief && <path d={path(belief)} fill="none" stroke={real ? "var(--fg-3)" : "var(--fg-2)"} strokeWidth={real ? 1.5 : 2.5} strokeDasharray="5 5" className="transition-[stroke] duration-300" />}
        {shown.map((l, i) => (
          <path key={l.label} d={path(l.f)} fill="none" stroke={l.accent ? "var(--accent)" : "var(--fg-2)"} strokeWidth={l.accent ? 3 : 2} strokeLinecap="round"
            className="rise" style={{ animationDelay: `${i * 80}ms`, filter: l.accent ? "drop-shadow(0 0 6px var(--accent))" : undefined }} />
        ))}
        <line x1={sx(cx)} x2={sx(cx)} y1={PAD.t - 6} y2={H - PAD.b} stroke="var(--fg-3)" strokeDasharray="2 3" />
        {readout.map((r, i) => {
          const f = i < shown.length ? shown[i]!.f : belief!;
          if (!Number.isFinite(f(cx, k))) return null;
          return <circle key={r.label} cx={sx(cx)} cy={sy(f(cx, k))} r={3.5} fill="var(--canvas)" stroke={i < shown.length && shown[i]!.accent ? "var(--accent)" : "var(--fg-2)"} strokeWidth={2} />;
        })}
      </svg>
      <div className="tnum mt-1 px-[2.5%] text-[12px] text-fg-3 [overflow-wrap:anywhere]" aria-hidden>
        <div className="flex flex-wrap justify-between gap-x-3"><span>{fmt(props.x.min, props.x.format)}</span><span className="ml-auto">{fmt(props.x.max, props.x.format)}</span></div>
        <div className="mt-1 text-center">{props.x.label} <span className="text-fg-2">{fmt(cx, props.x.format)}</span></div>
      </div>
      </div>
      {props.param && <div className="mt-6"><Slider p={props.param} x={k} set={setK} autoFocus={real} /></div>}
      {!real && <p className="mt-5 text-fg-2"><Drawn tail=": the dashed line." /></p>}
      <Caption text={props.caption} show={real} />
    </section>
  );
}

export function Matrix({ props }: { props: P<"Matrix"> }) {
  const { ready } = useBeat();
  const [marks, setMarks] = useState<boolean[][]>(() => props.rows.map(() => props.cols.map(() => false)));
  const [checked, setChecked] = useState(false);
  useEffect(() => ready(checked), [ready, checked]);
  useAction(!checked ? { label: "Check", run: () => setChecked(true) } : null);
  const wrong = checked ? marks.flat().filter((m, i) => m !== props.cells[Math.floor(i / props.cols.length)]![i % props.cols.length]).length : 0;
  return (
    <section>
      <Headline>{props.prompt}</Headline>
      <p className="mt-2 text-[13px] text-fg-3" aria-live="polite">{checked ? (wrong ? `${wrong} cell${wrong > 1 ? "s" : ""} off.` : "All right.") : "Tap the cells that are true."}</p>
      <HScroll className="mt-6">
        <table className="w-full min-w-[260px] border-collapse text-left">
          <thead>
            <tr>
              <th className="w-[30%]" />
              {props.cols.map((c) => <th key={c} scope="col" className="px-1 pb-3 align-bottom text-[12px] font-medium leading-tight text-fg-3">{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {props.rows.map((r, i) => (
              <tr key={r} className="border-t border-line">
                <th scope="row" className="py-2 pr-2 text-[15px] font-medium">{r}</th>
                {props.cols.map((c, j) => {
                  const on = marks[i]![j]!, truth = props.cells[i]![j]!;
                  const tone = !checked ? (on ? "bg-fg text-canvas" : "bg-surface text-fg-3 hover:bg-raised") : on === truth ? (truth ? "bg-ok-soft text-ok" : "bg-surface text-fg-3") : "bg-miss-soft text-miss nope";
                  return (
                    <td key={c} className="px-1 py-1.5">
                      <button type="button" disabled={checked} aria-pressed={on} aria-label={checked ? `${r}: ${c}: ${truth ? "true" : "false"}; ${on === truth ? "you had it right" : "you had it wrong"}` : `${r}: ${c}`}
                        onClick={() => setMarks((m) => m.map((row, a) => (a === i ? row.map((v, b) => (b === j ? !v : v)) : row)))}
                        className={`press grid h-10 w-full place-items-center rounded-xl font-mono text-[14px] ${tone}`}>
                        {checked ? (truth ? "✓" : on ? "✕" : "") : on ? "✓" : ""}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </HScroll>
      {checked && <p className="rise wrap-pretty mt-5 text-fg-2"><Inline text={props.explain} /></p>}
    </section>
  );
}

export function Delta({ props }: { props: P<"Delta"> }) {
  const [real, setReal] = useBelief(!!props.model);
  const peak = Math.max(props.before.value, props.after.value, props.model?.value ?? 0) || 1;
  const up = props.after.value >= props.before.value;
  const change = props.after.value - props.before.value;
  const base = Math.min(props.before.value, props.after.value);
  const top = Math.max(props.before.value, props.after.value);
  const share = (v: number) => Math.max(0.03, v / peak);
  const belief = real ? undefined : props.model;
  const [box, width] = useWidth<HTMLDivElement>();
  const show = (p: { label: string; value: number }) => ({ label: p.label, value: fmt(p.value, props.format) });
  const first = show(props.before);
  const second = belief ? { ...show(belief), label: `“${belief.label}”` } : show(props.after);
  // Counts the belief too, so the flip never swaps columns for rows.
  const fits = !width || columnsFit(width, [first, show(props.after), ...(props.model ? [show(props.model)] : [])], 2);
  return (
    <section>
      <Header title={props.title} real={real} set={setReal} belief={!!props.model} />
      <div ref={box}>
        {fits ? (
          <div className="grid grid-cols-2 grid-rows-[auto_auto] gap-x-[3px]">
            <div className="row-span-2 grid grid-rows-subgrid">
              <Column value={first.value} share={share(props.before.value)}>
                <span className="h-full rounded-t-[10px] rounded-b-[3px] bg-fg/25" />
              </Column>
              <ColumnLabel>{first.label}</ColumnLabel>
            </div>
            <div className="row-span-2 grid grid-rows-subgrid">
              <Column value={belief || up ? second.value : undefined} share={share(belief ? belief.value : top)}>
                {belief ? <span className="rise h-full rounded-t-[10px] rounded-b-[3px] bg-fg/45 outline-dashed outline-1 outline-fg-2" /> : (
                  <>
                    {up ? <span className="rise rounded-t-[10px] bg-accent shadow-[0_0_40px_-10px_var(--accent)]" style={{ height: `${(change / (top || 1)) * 100}%` }} /> : <Lost value={second.value} share={-change / top} />}
                    <span className="rounded-b-[3px] bg-fg/25" style={{ height: `${(base / (top || 1)) * 100}%` }} />
                  </>
                )}
              </Column>
              <ColumnLabel>{second.label}</ColumnLabel>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-y-3.5">
            <Row label={first.label} value={first.value} share={props.before.value / peak} tone="bg-fg/25" />
            <Row label={second.label} value={second.value} share={(belief ? belief.value : base) / peak} tone={belief ? "bg-fg/45" : "bg-fg/25"} change={belief ? undefined : { share: Math.abs(change) / peak, up }} />
          </div>
        )}
      </div>
      {real && (
        <div className="rise mt-6 border-t border-line pt-5">
          <div className={`tnum text-stat font-semibold leading-tight tracking-[-0.035em] ${up ? "text-accent" : "text-miss"}`}>{up ? "+" : "−"}{fmt(Math.abs(change), props.format)}</div>
          <div className="mt-0.5 text-[12.5px] text-fg-3">{props.change}</div>
        </div>
      )}
      {!real && <p className="mt-5 text-fg-2">This is what you counted.</p>}
      <Caption text={props.caption} show={real} />
    </section>
  );
}

export function Scene({ props }: { props: P<"Scene"> }) {
  useReadyNow();
  const [x, setX] = useState(props.param?.initial ?? 0);
  const shapes = useMemo(() => props.shapes.map((s) => ({ ...s, f: Object.fromEntries((["x", "y", "r", "ry", "x2", "y2"] as const).filter((k) => s[k] !== undefined).map((k) => [k, compile(s[k]!)])) })), [props.shapes]);
  const id = useId();
  const tones = [...new Set(props.shapes.filter((s) => s.arrow).map((s) => s.tone ?? "fg"))];
  return (
    <section>
      <Kicker>{props.title}</Kicker>
      <HScroll>
        <svg viewBox="0 0 100 60" className="block w-full min-w-[300px]" role="img" aria-label={`${props.title}${props.param ? `, ${props.param.label} ${fmt(x, props.param.format)}` : ""}`}>
          {/* One head per tone: WebKit ignores context-stroke and paints the heads black. */}
          <defs>{tones.map((t) => <marker key={t} id={`${id}-${t}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill={TONE[t]} /></marker>)}</defs>
          {shapes.map((s, i) => {
            const v = (k: string) => s.f[k]!(x);
            const color = TONE[s.tone ?? "fg"];
            if (s.kind === "circle") return (
              <g key={i}>
                <ellipse cx={v("x")} cy={v("y")} rx={Math.max(0, v("r"))} ry={Math.max(0, s.f.ry ? v("ry") : v("r"))} fill={s.fill ? color : "none"} stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeDasharray={s.dashed ? "4 4" : undefined}
                  style={s.fill && s.tone === "accent" ? { filter: "drop-shadow(0 0 2px var(--accent))" } : undefined} />
                {s.text && <text x={v("x")} y={v("y") + Math.max(0, s.f.ry ? v("ry") : v("r")) + 4.2} textAnchor="middle" className="fill-fg-2 text-[3.4px]">{s.text}</text>}
              </g>
            );
            if (s.kind === "line") return <line key={i} x1={v("x")} y1={v("y")} x2={v("x2")} y2={v("y2")} stroke={color} strokeWidth={1.75} vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeDasharray={s.dashed ? "4 4" : undefined} markerEnd={s.arrow ? `url(#${id}-${s.tone ?? "fg"})` : undefined} />;
            return <text key={i} x={v("x")} y={v("y")} textAnchor="middle" fill={color} className="text-[3.6px] font-medium">{s.text}</text>;
          })}
        </svg>
      </HScroll>
      {props.param && <div className="mt-6"><Slider p={props.param} x={x} set={setX} autoFocus /></div>}
      <Caption text={props.caption} />
    </section>
  );
}

let ctx: CanvasRenderingContext2D | null | undefined;
const measureText: Measure = (text, size, weight) => {
  if (ctx === undefined) ctx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!ctx) return estimate(text, size, weight);
  ctx.font = `${weight} ${size}px ${getComputedStyle(document.body).fontFamily}`;
  return ctx.measureText(text).width;
};

export function Loop({ props }: { props: P<"Loop"> }) {
  const id = useId();
  const [real, setReal] = useBelief(!!props.model);
  const edges: { from: string; to: string; label: string; sign?: string }[] = real ? props.edges : (props.model?.edges ?? []);
  const l = useMemo(() => layoutLoop(props.nodes, edges, measureText), [props.nodes, edges]);
  return (
    <section>
      <Header title={props.title} real={real} set={setReal} belief={!!props.model} />
      <HScroll>
        <svg viewBox={`0 0 ${l.width} ${l.height}`} style={{ minWidth: Math.ceil(l.width * 0.95) }} className="mx-auto block w-full max-w-[460px]" role="img" aria-label={edges.map((e) => `${e.from} to ${e.to}: ${e.label}`).join(". ")}>
          <defs><marker id={id} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--fg-3)" /></marker></defs>
          {l.edges.map((e, i) => (
            <g key={`${real}-${i}`} className="rise">
              <path d={e.d} fill="none" stroke="var(--line-strong)" strokeWidth={2.5} markerEnd={`url(#${id})`} />
              {real && [0, 1, 2].map((n) => <circle key={n} r={2.2} fill="var(--accent)" className="flow-dot" style={{ offsetPath: `path("${e.d}")`, animationDelay: `${(-n / 3) * 1.8}s` }} />)}
            </g>
          ))}
          {l.nodes.map((n) => (
            <g key={n.id}>
              <rect x={n.box.x} y={n.box.y} width={n.box.w} height={n.box.h} rx={n.box.h / 2} fill="var(--raised)" stroke="var(--line-strong)" />
              <text x={n.box.x + n.box.w / 2} y={n.box.y + n.box.h / 2} textAnchor="middle" dominantBaseline="middle" className="fill-fg text-[11px] font-semibold">{n.label}</text>
            </g>
          ))}
          {l.edges.map((e, i) => (
            <text key={`${real}-l${i}`} x={e.label.x} y={e.label.y + e.label.h / 2} dominantBaseline="middle" paintOrder="stroke" stroke="var(--canvas)" strokeWidth={4} className="rise fill-fg-3 text-[9.5px]">
              {e.edge.sign && <tspan className={e.edge.sign === "+" ? "fill-ok" : "fill-miss"} fontWeight={700}>{e.edge.sign} </tspan>}{e.edge.label}
            </text>
          ))}
        </svg>
      </HScroll>
      {!real && <p className="mt-4 text-fg-2"><Drawn tail=": a line that ends." /></p>}
      <Caption text={props.caption} show={real} />
    </section>
  );
}

const GREYS = ["var(--fg)", "var(--fg-2)", "var(--fg-3)"];

export function Dots({ props }: { props: P<"Dots"> }) {
  const [real, setReal] = useBelief(!!props.model);
  const cols = props.total <= 100 ? 10 : props.total <= 400 ? 20 : 40;
  const rows = Math.ceil(props.total / cols);
  const tone = (i: number): string => {
    if (!real) return i < (props.model?.count ?? 0) ? "var(--fg-2)" : "var(--line-strong)";
    let at = 0;
    for (const [n, g] of props.groups.entries()) {
      at += g.count;
      if (i < at) return g.accent ? "var(--accent)" : GREYS[n % GREYS.length]!;
    }
    return "var(--line-strong)";
  };
  const swatch = (n: number, g: { accent?: boolean }) => (g.accent ? "var(--accent)" : GREYS[n % GREYS.length]!);
  return (
    <section>
      <Header title={props.title} real={real} set={setReal} belief={!!props.model} />
      <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
      <svg viewBox={`0 0 ${cols * 10} ${rows * 10}`} className="block w-full" style={{ maxWidth: `calc(var(--dots-h) * ${cols / rows})` }} role="img"
        aria-label={real ? props.groups.map((g) => `${g.count} of ${props.total}: ${g.label}`).join(". ") : `${props.model?.count} of ${props.total}: ${props.model?.label}`}>
        {Array.from({ length: props.total }, (_, i) => (
          <circle key={i} cx={(i % cols) * 10 + 5} cy={Math.floor(i / cols) * 10 + 5} r={cols > 20 ? 3.4 : 3.8} fill={tone(i)} className="transition-[fill] duration-500" style={{ transitionDelay: `${Math.min(400, i)}ms` }} />
        ))}
      </svg>
      <div className="flex min-w-0 flex-1 basis-40 flex-wrap gap-x-6 gap-y-3">
        {(real ? props.groups : props.model ? [{ label: `“${props.model.label}”`, count: props.model.count }] : []).map((g, n) => (
          <div key={g.label} className="min-w-0">
            <div className="tnum text-num font-semibold leading-tight">{g.count.toLocaleString("en-US")}<span className="text-[13px] font-normal text-fg-3"> of {props.total.toLocaleString("en-US")}</span></div>
            <div className="flex items-center gap-1.5 text-[12.5px] text-fg-3"><span className="size-2 shrink-0 rounded-full" style={{ background: real ? swatch(n, g) : "var(--fg-2)" }} />{g.label}</div>
          </div>
        ))}
      </div>
      </div>
      <Caption text={props.caption} show={real} />
    </section>
  );
}

export function Trace({ props }: { props: P<"Trace"> }) {
  const { ready } = useBeat();
  const [i, setI] = useState(0);
  const [seen, setSeen] = useState(0);
  const last = props.steps.length - 1;
  useEffect(() => setSeen((s) => Math.max(s, i)), [i]);
  useEffect(() => ready(seen >= last), [ready, seen, last]);
  useAction(seen < last ? { label: "Next line", run: () => setI((n) => Math.min(last, n + 1)) } : null);
  const step = props.steps[i]!;
  const prev = new Map((props.steps[i - 1]?.vars ?? []).map((v) => [v.name, v.value]));
  const lines = props.code.split("\n");
  return (
    <section onKeyDown={(e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); setI(Math.min(last, i + 1)); }
      if (e.key === "ArrowUp") { e.preventDefault(); setI(Math.max(0, i - 1)); }
    }}>
      <Kicker>{props.title}</Kicker>
      <pre className="bleed overflow-x-auto bg-surface py-3 font-mono text-[13px] leading-[1.75] [overflow-wrap:normal]" tabIndex={0} aria-label={`Line ${step.line} of ${lines.length}`}>
        {lines.map((l, n) => (
          <div key={n} className={`-mx-[var(--gutter)] px-[var(--gutter)] transition-colors duration-200 ${n + 1 === step.line ? "bg-accent-soft shadow-[inset_3px_0_0_var(--accent)]" : ""}`}>
            <span className="mr-4 inline-block w-4 select-none text-right text-fg-3">{n + 1}</span>{l || " "}
          </div>
        ))}
      </pre>
      <div className="mt-5 flex items-center justify-between text-[12.5px] text-fg-3">
        <span>Step {i + 1} of {props.steps.length}</span>
        <span className="flex gap-1">
          <button type="button" disabled={i === 0} onClick={() => setI(i - 1)} className="press rounded-full px-2.5 py-1 hover:bg-surface disabled:opacity-30" aria-label="Previous line">↑</button>
          <button type="button" disabled={i === last} onClick={() => setI(i + 1)} className="press rounded-full px-2.5 py-1 hover:bg-surface disabled:opacity-30" aria-label="Next line">↓</button>
        </span>
      </div>
      <dl key={i} className="rows-end mt-2">
        {step.vars.map((v) => {
          const changed = prev.get(v.name) !== v.value;
          return (
            <div key={v.name} className="bleed flex items-baseline justify-between gap-4 border-t border-line py-2.5">
              <dt className="font-mono text-[13px] text-fg-2">{v.name}</dt>
              <dd className={`min-w-0 text-right font-mono text-[14px] ${changed ? "rise text-accent" : ""}`}>{v.value}</dd>
            </div>
          );
        })}
      </dl>
      {step.note && <p key={`n${i}`} className="rise wrap-pretty mt-4 text-fg-2"><Inline text={step.note} /></p>}
    </section>
  );
}

